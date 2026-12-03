/** Vietnamese local numbers use +84; explicit international numbers are preserved. */
export function normalizeLoginPhone(raw: string): string {
  const clean = raw.trim().replace(/[\s().-]/g, "");
  if (!clean || !/^\+?\d+$/.test(clean)) return "";
  const explicit = clean.startsWith("+") || clean.startsWith("00");
  const digits = clean.startsWith("+") ? clean.slice(1) : clean.startsWith("00") ? clean.slice(2) : clean;
  if (explicit && !digits.startsWith("84")) {
    return /^[1-9]\d{5,14}$/.test(digits) ? "+" + digits : "";
  }
  let national = digits;
  if ((explicit && digits.startsWith("84")) || (!explicit && /^84(?:0)?\d{9}$/.test(digits))) national = digits.slice(2);
  if (national.startsWith("0")) national = national.slice(1);
  return /^[1-9]\d{8}$/.test(national) ? "+84" + national : "";
}
