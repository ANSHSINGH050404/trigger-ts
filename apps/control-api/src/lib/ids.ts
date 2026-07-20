import { customAlphabet } from "nanoid";

const nano = customAlphabet("0123456789abcdefghijklmnopqrstuvwxyz", 21);

export function id(prefix: string) {
  return `${prefix}_${nano()}`;
}

export function randomToken(prefix: string) {
  const body = customAlphabet(
    "0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz",
    40,
  )();
  return `${prefix}_${body}`;
}
