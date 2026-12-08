import { z } from "zod";

type PasswordMessageKey = "signup.passwordMinCheck" | "signup.passwordLettersNumbersCheck" | "signup.passwordNoSpacesCheck";

export function newPasswordSchema(t: (key: PasswordMessageKey) => string) {
  return z.string()
    .refine(value => Array.from(value).length >= 8, t("signup.passwordMinCheck"))
    .refine(value => /\p{L}/u.test(value) && /\p{Nd}/u.test(value), t("signup.passwordLettersNumbersCheck"))
    // Include Python's additional whitespace characters so API and form agree.
    .refine(value => !/[\s\u0085\u001c-\u001f]/u.test(value), t("signup.passwordNoSpacesCheck"));
}
