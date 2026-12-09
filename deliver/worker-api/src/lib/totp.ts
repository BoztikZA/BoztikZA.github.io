import { HttpError } from "../types";
import { bytesToHex, timingSafeEqual } from "./ids";

const BASE32 = "ABCDEFGHIJKLMNOPQRSTUVWXYZ234567";
const STEP_SECONDS = 30;

function base64(bytes: Uint8Array): string {
  return btoa(String.fromCharCode(...bytes));
}

function unbase64(value: string): Uint8Array {
  try {
    const raw = atob(value.replace(/-/g, "+").replace(/_/g, "/"));
    return Uint8Array.from(raw, (char) => char.charCodeAt(0));
  } catch { throw new HttpError(503, "totp_not_configured", "Two-factor sign-in is not configured."); }
}

function base32Decode(value: string): Uint8Array {
  const clean = value.replace(/=|\s/g, "").toUpperCase();
  if (!/^[A-Z2-7]+$/.test(clean)) throw new Error("Invalid base32 secret");
  let bits = 0, bitCount = 0;
  const output: number[] = [];
  for (const char of clean) {
    bits = (bits << 5) | BASE32.indexOf(char);
    bitCount += 5;
    if (bitCount >= 8) { output.push((bits >>> (bitCount - 8)) & 255); bitCount -= 8; }
  }
  return new Uint8Array(output);
}

export function newTotpSecret(): string {
  const raw = crypto.getRandomValues(new Uint8Array(20));
  let bits = 0, bitCount = 0, result = "";
  for (const byte of raw) {
    bits = (bits << 8) | byte; bitCount += 8;
    while (bitCount >= 5) { result += BASE32[(bits >>> (bitCount - 5)) & 31]; bitCount -= 5; }
  }
  if (bitCount) result += BASE32[(bits << (5 - bitCount)) & 31];
  return result;
}

function encryptionKey(secret: string): Promise<CryptoKey> {
  const bytes = unbase64(secret.trim());
  if (bytes.length !== 32) throw new HttpError(503, "totp_not_configured", "Two-factor sign-in is not configured.");
  return crypto.subtle.importKey("raw", bytes, "AES-GCM", false, ["encrypt", "decrypt"]);
}

export async function encryptTotpSecret(value: string, keySecret: string): Promise<{ ciphertext: string; iv: string }> {
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const key = await encryptionKey(keySecret);
  const encrypted = await crypto.subtle.encrypt({ name: "AES-GCM", iv }, key, new TextEncoder().encode(value));
  return { ciphertext: base64(new Uint8Array(encrypted)), iv: base64(iv) };
}

export async function decryptTotpSecret(ciphertext: string, iv: string, keySecret: string): Promise<string> {
  try {
    const key = await encryptionKey(keySecret);
    const plain = await crypto.subtle.decrypt({ name: "AES-GCM", iv: unbase64(iv) }, key, unbase64(ciphertext));
    return new TextDecoder().decode(plain);
  } catch (error) {
    if (error instanceof HttpError) throw error;
    throw new HttpError(503, "totp_unavailable", "Two-factor sign-in is temporarily unavailable.");
  }
}

export async function totpCode(secret: string, counter: number): Promise<string> {
  const key = await crypto.subtle.importKey("raw", base32Decode(secret), { name: "HMAC", hash: "SHA-1" }, false, ["sign"]);
  const input = new Uint8Array(8);
  let value = BigInt(counter);
  for (let index = 7; index >= 0; index--) { input[index] = Number(value & 255n); value >>= 8n; }
  const digest = new Uint8Array(await crypto.subtle.sign("HMAC", key, input));
  const offset = digest[19]! & 15;
  const number = ((digest[offset]! & 127) << 24) | (digest[offset + 1]! << 16) | (digest[offset + 2]! << 8) | digest[offset + 3]!;
  return String(number % 1_000_000).padStart(6, "0");
}

export async function verifyTotpCode(secret: string, code: string, now = Date.now()): Promise<number | null> {
  if (!/^\d{6}$/.test(code)) return null;
  const current = Math.floor(now / 1000 / STEP_SECONDS);
  for (const counter of [current - 1, current, current + 1]) {
    if (timingSafeEqual(await totpCode(secret, counter), code)) return counter;
  }
  return null;
}

export function totpUri(secret: string, email: string): string {
  const issuer = "Boztik Command Centre";
  return `otpauth://totp/${encodeURIComponent(`${issuer}:${email}`)}?secret=${secret}&issuer=${encodeURIComponent(issuer)}&algorithm=SHA1&digits=6&period=30`;
}
