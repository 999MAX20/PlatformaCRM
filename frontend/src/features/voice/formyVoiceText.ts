const greeting = String.raw`привет|здравствуй(?:те)?|добрый\s+(?:день|вечер)|доброе\s+утро|как\s+(?:(?:у\s+тебя|у\s+вас)\s+)?дела|как\s+ты|как\s+поживаешь`;
const command = String.raw`покажи|посмотри|проверь|найди|подскажи|скажи|расскажи|создай|запиши|открой|перенеси|отмени|напомни|помоги|можешь|поручи|передай`;
const leadIn = String.raw`(?:(?:а|ну|так|пожалуйста)[,\s]+)*`;
const continuation = String.raw`${leadIn}(?:${greeting}|${command}|ты|что|где|когда|сколько)(?![\p{L}\p{M}\p{N}_])`;
const afterPreposition = String.raw`${leadIn}(?:${greeting}|${command}|сколько\s+стоит|какая\s+цена)(?![\p{L}\p{M}\p{N}_])`;
const nameEnd = String.raw`(?=$|[,.!?…:])|(\s+)(?=${continuation})`;
const afterGreeting = new RegExp(String.raw`^(${greeting})[\s,]+(?:(?:в|у)\s+)?(?:форм[аеиы]|formy)(?:${nameEnd})`, "iu");
const atStart = new RegExp(String.raw`^(?:форми|formy|форм[аеы](?=[,\s]+${continuation})|в\s+форме(?=[,\s]+${afterPreposition}))(?:${nameEnd})`, "iu");
const speechGap = /[[(]\s*(?:inaudible|unintelligible|unclear(?: speech)?|неразборчиво|невнятная речь|түсініксіз(?: сөздер)?)\s*[\])]/iu;
const soundCaption = /\s*[[(]\s*(?:(?:intro |outro |background )?(?:music|jingle)|music playing|(?:background )?noise|silence|applause|laughter|музыка|шум|тишина|аплодисменты|смех|музыка ойнап тұр|шу|тыныштық|күлкі)\s*[\])]\s*/giu;

export function formyVoiceText(transcript: string) {
  // A speech gap may hide a required part of the command.
  if (speechGap.test(transcript)) return "";
  const speech = transcript.replace(soundCaption, " ").trim();
  if (!/[\p{L}\p{N}]/u.test(speech)) return "";
  return speech
    .replace(afterGreeting, (_, salutation: string, space?: string) => `${salutation}, Formy${space ? ", " : ""}`)
    .replace(atStart, (_, space?: string) => `Formy${space ? ", " : ""}`);
}
