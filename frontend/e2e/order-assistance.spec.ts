import {test,expect} from "@playwright/test";
import {execFileSync} from "node:child_process";
import {ru} from "../src/lib/i18n/ru";
import {kk} from "../src/lib/i18n/kk";
import {requireIsolatedEnvironment} from "./isolated-environment.mjs";
requireIsolatedEnvironment();

for(const locale of ["ru","kk"] as const)test(`manual order ${locale}: save and reopen without field assistance`,async({page},info)=>{
 const t=locale==="ru"?ru:kk;
 const assistanceRequests: string[] = [];
 page.on("request", request => {
   if (request.url().includes("/api/medical/assistance/") || request.url().includes("/api/ai/speech/")) assistanceRequests.push(request.url());
 });
 const entry=JSON.parse(execFileSync(process.env.E2E_PYTHON!,["e2e/clinical-runtime.py","order-completion-prepare"],{env:process.env,windowsHide:true,encoding:"utf8"}).trim().split(/\r?\n/).at(-1)!);
 await page.addInitScript(language=>localStorage.setItem("ai_smb_language",language),locale);await page.goto("/login");
 await page.locator('input[name="email"]').fill(entry.email);await page.locator('input[name="password"]').fill(process.env.E2E_PASSWORD!);
 const login=page.waitForResponse(r=>r.url().includes("/api/auth/token/")&&r.request().method()==="POST");await page.locator('form button[type="submit"]').click();const token=(await(await login).json()).access;await expect(page).toHaveURL(/\/app\//);
 const appointment=await(await page.request.get(`${process.env.E2E_API_BASE_URL}/api/appointments/${entry.appointment_id}/`,{headers:{Authorization:`Bearer ${token}`}})).json();
 await page.goto(`/app/patients/${appointment.client}/medical-record`);
 await page.getByRole("tab", { name: t["medical.orders.title"], exact: true }).click();
 const orders = page.getByRole("region", { name: t["medical.orders.title"], exact: true });
 await orders.getByRole("button", { name: t["medical.orders.create"], exact: true }).click();
 const editor = page.getByRole("dialog", { name: t["medical.orders.create"], exact: true });
 await editor.locator("select").first().selectOption({ index: 1 });
 const input = editor.getByRole("textbox", { name: t["medical.orders.text"], exact: true });
 const expected = locale === "ru" ? "Учебное назначение введено вручную" : "Оқу тағайындауы қолмен енгізілді";
 await input.fill(expected);
 await expect(editor.getByRole("button", { name: t["medical.assistance.format"], exact: true })).toHaveCount(0);
 await expect(editor.getByRole("button", { name: t["medical.assistance.dictate"], exact: true })).toHaveCount(0);
 await expect(editor.getByRole("button", { name: "Formy", exact: true })).toHaveCount(0);
 await page.setViewportSize(locale === "ru" ? { width: 1440, height: 1000 } : { width: 390, height: 844 });
 await editor.screenshot({ path: info.outputPath("manual-order.png") });
 await editor.getByRole("button", { name: t["medical.clinical.save"], exact: true }).click();
 await expect(editor).toHaveCount(0);
 await orders.getByRole("button", { name: `${t["common.open"]}: ${t["medical.orders.other"]}` }).click();
 await expect(page.getByRole("dialog", { name: t["medical.orders.other"], exact: true })).toContainText(expected);
 expect(assistanceRequests).toEqual([]);
});
