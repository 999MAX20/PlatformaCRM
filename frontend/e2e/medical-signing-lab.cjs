// Standalone Playwright exercise. The credential and one-time values only cross private process pipes.
const { chromium, expect } = require("@playwright/test");
const { AxeBuilder } = require("@axe-core/playwright");
const assert = require("node:assert/strict");
const { createHash } = require("node:crypto");
const fs = require("node:fs");
const path = require("node:path");
const cfg = JSON.parse(fs.readFileSync(0, "utf8"));
assert.equal(cfg.base, "http://127.0.0.1:5173");
for (const endpoint of [cfg.phone, cfg.api]) {
  if (!/^http:\/\/127\.0\.0\.1:\d+$/.test(endpoint) || [5173, 8000, 8001].includes(Number(new URL(endpoint).port))) throw Error("Invalid lab endpoint");
}
const seen = [], failures = [];
let stage = "start", active;
function progress(step, page) {
  stage = step;
  if (page) active = page;
  console.log("step", step);
}
const locationFor = item => cfg.base + "/app/documents/view/" + item.version + "?patient=" + cfg.patient + "&appointment=" + cfg.appointment;
const button = (page, name) => page.getByRole("button", { name, exact: true });
const signed = (page, method) => page.locator('[data-testid="patient-signature-status"][data-method="' + method + '"][data-state="signed"]');
const signing = page => page.getByTestId("document-signing");
const shown = (loc, timeout = 35000) => loc.first().waitFor({ state: "visible", timeout });
const control = async (page, text) => {
  const target = button(page, text).first();
  await shown(target);
  await target.click();
};
async function accessibility(page, selector) {
  const audit = await new AxeBuilder({page}).include(selector).withTags(["wcag2a","wcag2aa","wcag21a","wcag21aa"]).analyze();
  const issues = audit.violations.filter(x => x.impact === "serious" || x.impact === "critical");
  if (issues.length) {
    console.error("axe", issues.map(x=>[x.id,x.nodes.slice(0,2).map(node=>node.target)]));
    throw Error("Accessibility regression");
  }
}
async function viewport(page) {
  const over = await page.evaluate(() => document.documentElement.scrollWidth - innerWidth);
  if (over > 1) throw Error("Unexpected horizontal scrolling");
}
async function shot(page, file, target, fullPage = false) {
  await viewport(page);
  await page.evaluate(() => document.fonts.ready);
  const mask = [page.getByTestId("patient-sms-message"), page.locator("input[readonly], input[type=password], input[autocomplete=one-time-code]")];
  const settings = { path: path.join(cfg.output, file + ".png"), mask, maskColor: "#DDEAE6", animations:"disabled" };
  if (target) await target.first().screenshot(settings);
  else await page.screenshot({ ...settings, fullPage });
}
async function context(browser, mobile) {
  const ctx = await browser.newContext({ serviceWorkers: "block", locale: "ru-RU",
    viewport: mobile ? {width: 390,height:844} : {width:1440,height:960},
    isMobile: !!mobile, hasTouch:!!mobile, timezoneId:"Asia/Qyzylorda" });
  await ctx.addInitScript(() => { if (location.origin === "http://127.0.0.1:5173") localStorage.setItem("ai_smb_language","ru"); });
  ctx.setDefaultTimeout(40000);
  ctx.on("page", page => {
    const safe = text => text.replace(/[A-Za-z0-9_-]{30,}|\d{6,}/g,"…").replace(/https?:\/\/[^\s]*/g,"(local)").slice(0,250);
    page.on("pageerror", err => { failures.push(err.name); console.error("pageerror",safe(err.message)); });
    page.on("console", msg => {
      if (msg.type() === "error" && !msg.text().startsWith("Failed to load resource")) console.error("render",safe(msg.text()));
    });
  });
  // Freeze Vite hot updates in these disposable tabs, and keep every socket offline.
  await ctx.routeWebSocket("**/*", socket => socket.onMessage(() => {}));
  await ctx.route("**/*", async route => {
    const req = route.request(), u = new URL(req.url());
    if (u.origin === cfg.phone && u.pathname.startsWith("/launch/")) return route.continue();
    if (u.origin !== cfg.base) return route.abort();
    if (u.pathname === "/api/notifications/events/") return route.fulfill({status:204, body:""});
    if (!/^\/(api|health|ready)(\/|$)/.test(u.pathname)) {
      return req.method() === "GET" || req.method() === "HEAD" ? route.continue() : route.abort();
    }
    try {
      const response = await route.fetch({url: cfg.api + u.pathname + u.search,
        headers:await req.allHeaders(), timeout:65000, maxRedirects:0});
      if (u.pathname.includes("medical/") || response.status() >= 400) {
        const record = [req.method(), u.pathname, response.status()];
        seen.push(record);
        if (response.status() >= 400) console.log("http", ...record);
      }
      await route.fulfill({response});
    } catch { await route.abort().catch(()=>{}); }
  });
  return ctx;
}
async function auth(ctx) {
  const page = await ctx.newPage();
  progress("doctor-login", page);
  await page.goto(cfg.base + "/login", {waitUntil:"domcontentloaded"});
  await page.locator('input[name="email"]').fill(cfg.email);
  await page.locator('input[name="password"]').fill(cfg.password);
  await page.locator('form button[type="submit"]').click();
  await page.waitForURL(/\/app\//);
  return page;
}
async function open(page, item) {
  progress("document-" + item.version, page);
  await page.goto(locationFor(item), {waitUntil:"domcontentloaded"});
  await shown(page.getByTestId("medical-document-detail"), 75000);
  const expand = page.locator("details:not([open]) > summary").filter({hasText: /Сведения и проверка|Подписание и проверка/});
  // The detail container is visible before its revision and actions are hydrated.
  await shown(expand.or(signing(page)), 75000);
  if (await expand.count()) await expand.first().click();
  await shown(signing(page));
  await shown(page.getByTestId("sms-signing"));
  await shown(page.getByTestId("egov-mobile-signing"));
  await accessibility(page,'[data-testid="document-signing"]');
  await viewport(page);
}
async function inbox() {
  const data = await fetch(cfg.phone + "/inbox", { headers:{Authorization:"Bearer " + cfg.deviceKey} });
  if (data.status !== 200) throw Error("Phone unavailable");
  return data.json();
}
async function smsLink(page, egov = false) {
  const before = (await inbox()).length;
  const panel = egov ? page.getByTestId("egov-mobile-signing") : signing(page);
  if (egov) await control(panel,"Подготовить ссылку для пациента");
  else await control(panel, "Начать подписание по SMS");
  const check = panel.getByRole("checkbox").first();
  await shown(check);
  const next = button(panel, egov ? "Отправить ссылку по SMS" : "Создать ссылку для подписи");
  await expect(next).toBeDisabled();
  await check.check();
  await next.click();
  if (!egov) await control(panel, "Отправить ссылку по SMS");
  await shown(panel.getByText("SMS принято к отправке.", {exact:true}));
  const messages = await inbox();
  if (messages.length !== before + 1) throw Error("Unexpected number of link messages");
  const link = messages.at(-1).split(" ").at(-1);
  if (!link.startsWith(cfg.base + "/medical-signing#" + (egov ? "egov." : "")) || link.includes(cfg.iin)) throw Error("Invalid patient link");
  return link;
}
async function identify(page, item, negative) {
  const input = page.locator('input[type="password"]');
  await shown(input);
  if (negative) {
    await input.fill("000000000000");
    await control(page,"Открыть документ");
    await shown(page.getByText("ИИН не совпадает. Проверьте 12 цифр.",{exact:true}));
    if (await page.getByText(item.title).count()) throw Error("Document shown before identity check");
  }
  await input.fill(cfg.iin);
  await control(page,"Открыть документ");
  await shown(page.getByText(item.title,{exact:true}));
}
async function readPdf(page, item) {
  const content = page.waitForResponse(r => r.url().endsWith("/preview/") && r.request().method() === "POST");
  await control(page,"Просмотреть PDF");
  const response = await content;
  if (response.status() !== 200 || !response.headers()["cache-control"]?.includes("no-store") ||
      createHash("sha256").update(await response.body()).digest("hex") !== item.sha) throw Error("Wrong signing PDF");
  const viewer = page.getByTestId("patient-sms-preview");
  await shown(viewer);
  await shown(viewer.locator("canvas"));
  await viewport(page);
  await viewer.getByRole("button",{name:"Закрыть",exact:true}).last().click();
  await viewer.waitFor({ state: "hidden" });
}
// A manual session uses separate, disposable staff and patient contexts. Only the latter can read the simulated SMS.
async function devices(browser) {
  const desk = await context(browser, false);
  const page = await auth(desk);
  await open(page, cfg.sms);
  const registry = await desk.newPage();
  await registry.goto(cfg.base + "/app/documents/registry", {waitUntil:"domcontentloaded"});
  await shown(registry.getByText(cfg.egov.title, {exact:true}));
  const handset = await context(browser, true);
  const phone = await handset.newPage();
  const address = cfg.phone + "/phone";
  await phone.route(address, async route => {
    const messages = (await inbox()).reverse().map(text => {
      const value = text.split(" ").at(-1);
      if (/^[0-9]{6}$/.test(value)) return '<p>Код из SMS <strong>' + value + '</strong></p>';
      const url = new URL(value);
      if (url.origin !== cfg.base || url.pathname !== "/medical-signing" || !/^#(egov\.)?[a-zA-Z0-9_-]{43}$/.test(url.hash)) {
        throw Error("Unexpected test message");
      }
      return '<p><a target="_blank" rel="noreferrer" href="' + url.href + '">Открыть ИДС · ' +
        (url.hash.startsWith("#egov.") ? "eGov Mobile" : "SMS") + '</a></p>';
    });
    await route.fulfill({status:200, headers:{"Cache-Control":"no-store","Referrer-Policy":"no-referrer",
      "Content-Security-Policy":"default-src 'none'; style-src 'unsafe-inline'; frame-ancestors 'none'"},
      contentType:"text/html; charset=utf-8",body:'<!doctype html><html lang="ru"><meta charset="utf-8">' +
      '<meta name="viewport" content="width=device-width, initial-scale=1"><title>Телефон · PlatformaCRM</title>' +
      '<style>body{font:16px/1.5 system-ui,sans-serif;color:#182320;margin:24px}h1{font-size:22px}' +
      'p{padding:14px 0;border-bottom:1px solid #dae4de}strong{font-size:22px}a{color:#00674e}</style>' +
      '<main><h1>Учебный телефон</h1><p>Сообщения доступны только в этой сессии. Учебный ИИН заполнится при открытии ссылки.</p>' +
      '<a href="/phone">Обновить сообщения</a>' + (messages.join("") || "<p>Сообщений пока нет</p>") + '</main></html>'});
  });
  await phone.goto(address);
  return {desk, page, registry, handset, phone};
}
async function openMessage(phone, method) {
  await phone.reload();
  const link = phone.getByRole("link",{name:"Открыть ИДС · " + method,exact:true}).first();
  await shown(link);
  const [tab] = await Promise.all([phone.context().waitForEvent("page"), link.click()]);
  return tab;
}
async function practice(browser) {
  const {desk, page, registry, handset, phone} = await devices(browser);
  const second = await desk.newPage();
  await open(second,cfg.egov);
  await page.bringToFront();
  await phone.bringToFront();
  handset.on("page", tab => {
    tab.on("domcontentloaded", async () => {
      if (tab.url().startsWith(cfg.base + "/medical-signing#")) {
        await tab.locator('input[type="password"]').fill(cfg.iin).catch(()=>{});
      }
    });
  });
  console.log("Учебные окна открыты на 30 минут. Закройте вкладку телефона для выхода.");
  await Promise.race([
    phone.waitForEvent("close", {timeout:0}), registry.waitForEvent("close", {timeout:0}),
    new Promise(resolve => { const timer = setTimeout(resolve, 1800000); timer.unref(); }),
  ]);
}

async function run(browser) {
  const {desk:staff,page:doctor,registry,handset,phone} = await devices(browser);
  await doctor.bringToFront();
  await shot(doctor,"01-methods",signing(doctor));
  progress("send-sms",doctor);
  const link = await smsLink(doctor);
  progress("registry-pending",registry);
  await registry.bringToFront();
  await shown(registry.locator('[data-method="sms"][data-state="pending"]'));
  await shot(registry,"02-registry-pending");
  const patient = await openMessage(phone,"SMS");
  progress("patient-sms-identity",patient);
  await shown(button(patient,"Открыть документ"));
  if(patient.url()!==link) throw Error("Wrong SMS destination");
  await accessibility(patient,"main");
  await shot(patient,"03-identity",null,true);
  await identify(patient,cfg.sms,true);
  await expect(button(patient,"Отправить SMS-код")).toBeDisabled();
  progress("patient-sms-preview",patient);
  await readPdf(patient, cfg.sms);
  await control(patient,"Отправить SMS-код");
  const input = patient.locator("input[autocomplete=one-time-code]");
  await shown(input);
  await phone.reload();
  const code = await phone.locator("strong").first().innerText();
  if ((await inbox()).length !== 2 || !/^[0-9]{6}$/.test(code)) throw Error("Unexpected code messages");
  await accessibility(patient,"main");
  if ((await doctor.locator("body").textContent()).includes(code)) throw Error("Code leaked to clinician");
  await expect(button(patient,"Отправить код ещё раз")).toBeDisabled();
  await shot(patient,"04-code",null,true);
  progress("restore-code",patient);
  await patient.reload({waitUntil:"domcontentloaded"});
  await identify(patient,cfg.sms,false);
  await shown(input);
  await input.fill(code === "000000" ? "999999" : "000000");
  await control(patient,"Подписать документ");
  await shown(patient.getByText(/Код неверный или просрочен/));
  await input.fill(code);
  await control(patient,"Подписать документ");
  await shown(patient.getByText("Подписан",{exact:true}));
  await shot(patient,"05-sms-signed",null,true);
  progress("verify-sms-registry",registry);
  await registry.bringToFront();
  await shown(signed(registry,"sms"));
  if (await signed(registry,"egov").count()) throw Error("Incorrect eGov status");
  await shot(registry,"06-registry-sms");
  await doctor.bringToFront();
  await shown(signed(doctor,"sms"));
  progress("reopen-sms",doctor);
  await doctor.reload({waitUntil:"domcontentloaded"});
  await shown(doctor.getByTestId("medical-document-detail"),75000);
  await shown(signed(doctor,"sms").filter({visible:true}));
  await patient.close();
  progress("send-egov",doctor);
  await open(doctor,cfg.egov);
  const mobileLink = await smsLink(doctor,true);
  const mobile = await openMessage(phone,"eGov Mobile");
  progress("patient-egov",mobile);
  await identify(mobile,cfg.egov,false);
  await expect(button(mobile,"Подписать через eGov Mobile")).toBeDisabled();
  await readPdf(mobile,cfg.egov);
  await control(mobile,"Подписать через eGov Mobile");
  const launch = mobile.getByRole("link",{name:"Открыть учебную страницу"});
  await shown(launch);
  await accessibility(mobile,"main");
  await shot(mobile,"07-egov-pending",null,true);
  await registry.bringToFront();
  await shown(registry.locator('[data-method="egov"][data-state="pending"]'));
  await shown(signed(registry,"sms"));
  await shot(registry,"08-registry-egov");
  await mobile.bringToFront();
  progress("sign-test-cms",mobile);
  const [device] = await Promise.all([handset.waitForEvent("page"), launch.click()]);
  progress("sign-test-cms",device);
  await shown(button(device,"Подписать учебный PDF"));
  await shot(device,"09-device",null,true);
  await mobile.close();
  await control(device,"Подписать учебный PDF");
  await shown(device.getByRole("heading",{name:"Подпись подготовлена"}),60000);
  await device.close();
  progress("refresh-after-patient-left",doctor);
  await doctor.bringToFront();
  await shown(button(doctor,"Проверить результат eGov"));
  const check = doctor.waitForResponse(r=>r.url().endsWith("/egov-refresh/"),{timeout:70000});
  await control(doctor,"Проверить результат eGov");
  if ((await check).status() !== 200) throw Error("Unable to verify after patient left");
  await shown(signing(doctor).getByText("Подписан пациентом", {exact:true}),60000);
  progress("both-signed",registry);
  await registry.bringToFront();
  await shown(signed(registry,"egov"));
  await shown(signed(registry,"sms"));
  await registry.reload({waitUntil:"domcontentloaded"});
  for (const method of ["sms","egov"]) {
    const row = registry.getByRole("listitem").filter({hasText:cfg[method].title});
    await shown(signed(row,method));
    if (await signed(row,method).count() !== 1) throw Error("Wrong document association");
  }
  await shot(registry,"10-both-signed");
  await registry.setViewportSize({width:390,height:844});
  await registry.getByRole("listitem").filter({hasText:cfg.sms.title}).first().scrollIntoViewIfNeeded();
  await shot(registry,"11-both-mobile");
  const reopened = await handset.newPage();
  progress("egov-final-patient",reopened);
  await reopened.goto(mobileLink,{waitUntil:"domcontentloaded"});
  await identify(reopened,cfg.egov,false);
  await shown(reopened.getByText("Подписан пациентом",{exact:true}));
  await shot(reopened,"12-egov-signed",null,true);
  if ((await inbox()).length !== 3) throw Error("Unexpected message count");
  await handset.close();
  await staff.close();
}
(async () => {
  const browser = await chromium.launch({headless:!cfg.practice, args:["--disable-background-networking"]});
  try {
    if (cfg.practice) return await practice(browser);
    await run(browser);
    if (failures.length) throw Error("Page errors");
    console.log("PASS browser", seen.length, "medical responses checked");
  } catch (e) {
    console.error("FAILED", stage, e.name, (e.stack || "").split("\n").filter(line=>line.includes("medical-signing-lab.cjs:")).slice(-3).join(" ").replace(/https?:\S+/g,""));
    if (active && !active.isClosed() && !cfg.practice) {
      console.error("page", new URL(active.url()).origin === cfg.base ? new URL(active.url()).pathname : "loopback");
      const labels = await active.locator("h1,h2,h3,h4,h5,button,summary,[role=alert]").allTextContents().catch(()=>[]);
      console.error("controls", labels.map(s=>s.slice(0,95).replace(/[a-zA-Z0-9_-]{23,}|[0-9]{5,}/g,"…")).filter(Boolean).slice(-25));
    }
    process.exitCode = 1;
  } finally {
    if (!cfg.practice) fs.writeFileSync(path.join(cfg.output, "requests.json"), JSON.stringify(seen));
    await browser.close();
  }
})();
