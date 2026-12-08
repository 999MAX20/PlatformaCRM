import assert from "node:assert/strict";
import test from "node:test";
import { newPasswordSchema } from "../../src/features/auth/passwordPolicy.ts";

const schema = newPasswordSchema(key => key);

for (const password of [
  "Abcdef1", "OnlyLetters", "92764183", "!@#$%^&*",
  "Abcdef1 ", " Abcdef12", "Abcd ef12", "Abcd\tef12", "Abcd\nef12",
  "Abcd\u00a0ef12", "Abcd\u0085ef12", "Abcd\u001cef12", "Abcd\ufeffef12", "A1😀😀😀😀",
]) {
  test(`reject ${JSON.stringify(password)}`, () => assert.equal(schema.safeParse(password).success, false));
}

for (const password of ["Qm7vR2zx", "qmvtrz8x", "Құпиясөз7", "Әріптер٢", "A7😀😀😀😀😀😀"]) {
  test(`accept ${JSON.stringify(password)}`, () => assert.equal(schema.parse(password), password));
}
