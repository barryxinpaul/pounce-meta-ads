import { readFile, stat } from "node:fs/promises";
import { basename } from "node:path";
import { isIP } from "node:net";

const MAX_BYTES = 30 * 1024 * 1024;

export function imageType(b: Buffer): string | undefined {
  if (b.subarray(0, 3).equals(Buffer.from([0xff, 0xd8, 0xff]))) return "image/jpeg";
  if (b.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))) return "image/png";
  if (/^GIF8[79]a$/.test(b.toString("latin1", 0, 6))) return "image/gif";
  if (b.toString("latin1", 0, 4) === "RIFF" && b.toString("latin1", 8, 12) === "WEBP") return "image/webp";
  return undefined;
}

/** Only public https hosts, named rather than numbered, so an ad tool can't be used to read a private network. */
export function publicHttps(raw: string): URL {
  const url = new URL(raw);
  const host = url.hostname.replace(/^\[|\]$/g, "");
  if (url.protocol !== "https:" || isIP(host) || !host.includes(".") || /\.(local|internal|localhost)$/.test(host)) {
    throw new Error("Give a public https image URL.");
  }
  return url;
}

export async function download(raw: string, fetchImpl: typeof fetch = fetch, hosts?: RegExp): Promise<{ bytes: Buffer; type: string }> {
  const url = publicHttps(raw);
  if (hosts && !hosts.test(url.hostname)) throw new Error(`Unexpected image host ${url.hostname}.`);
  const res = await fetchImpl(url, { redirect: "error" });
  if (!res.ok) throw new Error(`Couldn't download the image (${res.status}).`);
  return checked(Buffer.from(await res.arrayBuffer()), url.pathname);
}

function checked(bytes: Buffer, name: string) {
  const type = imageType(bytes);
  if (!type) throw new Error(`${basename(name)} isn't an image Pounce can upload (JPEG, PNG, GIF or WebP).`);
  if (bytes.length > MAX_BYTES) throw new Error(`${basename(name)} is over 30 MB.`);
  return { bytes, type };
}

/** Checks the contents, not the file name: a key renamed to .png must not leave the machine. */
export async function loadImage(a: { file_path?: string; image_url?: string }): Promise<{ bytes: Buffer; name: string }> {
  if (a.file_path) {
    if ((await stat(a.file_path)).size > MAX_BYTES) throw new Error(`${basename(a.file_path)} is over 30 MB.`);
    return { bytes: checked(await readFile(a.file_path), a.file_path).bytes, name: basename(a.file_path) };
  }
  if (a.image_url) return { bytes: (await download(a.image_url)).bytes, name: basename(new URL(a.image_url).pathname) || "image" };
  throw new Error("Give file_path or image_url.");
}
