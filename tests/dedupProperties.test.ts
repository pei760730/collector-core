/**
 * 去重規則的屬性測試:固定種子的亂數網址,跑完整的 parseMessage → cleanUrl → groupKey。
 *
 * 契約向量(contracts/voc)只列得出想得到的網址。這裡守的是規則本身:
 *   - 同一支影片,不管哪種網址形態、帶什麼分享參數、外面包幾層轉址,都是同一把鍵(否則重複收)。
 *   - 不同影片一定不同鍵(否則新素材被回「已收過」、靜默丟棄 —— #65 的事故形態)。
 * 種子固定,失敗可重現;不碰網路。
 */
import { describe, expect, it } from "vitest";

import { cleanUrl } from "../src/pipeline/cleanUrl.js";
import { groupKey } from "../src/pipeline/groupKey.js";
import { parseMessage } from "../src/pipeline/parse.js";

const ROUNDS = 400;
const DIGITS = "0123456789";
const HEX = `${DIGITS}abcdef`;
const CODE = `ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz${DIGITS}_-`;

/** mulberry32:同一顆種子永遠產生同一串。 */
function random(seed: number) {
  let a = seed;
  const next = (): number => {
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
  const pick = <T>(xs: readonly T[]): T => xs[Math.floor(next() * xs.length)] as T;
  const text = (n: number, alphabet: string): string => Array.from({ length: n }, () => pick([...alphabet])).join("");
  return { next, pick, text };
}
type Random = ReturnType<typeof random>;

interface Shape {
  id: (r: Random) => string;
  forms: ((id: string) => string)[];
}

const SHAPES: Record<string, Shape> = {
  tiktok: {
    id: (r) => r.text(19, DIGITS),
    forms: [
      (i) => `https://www.tiktok.com/@u.x/video/${i}`,
      (i) => `https://m.tiktok.com/@u/video/${i}`,
      (i) => `https://tiktok.com/@u/video/${i}/`,
    ],
  },
  instagram: {
    id: (r) => `D${r.text(10, CODE)}`,
    forms: [
      (i) => `https://www.instagram.com/reel/${i}/`,
      (i) => `https://www.instagram.com/p/${i}`,
      (i) => `https://instagram.com/reels/${i}/`,
      (i) => `https://www.instagram.com/some.user/reel/${i}/`,
    ],
  },
  youtube: {
    id: (r) => r.text(11, CODE),
    forms: [
      (i) => `https://www.youtube.com/watch?v=${i}`,
      (i) => `https://youtu.be/${i}`,
      (i) => `https://m.youtube.com/watch?app=desktop&v=${i}`,
      (i) => `https://www.youtube.com/shorts/${i}`,
      (i) => `https://www.youtube.com/live/${i}`,
    ],
  },
  facebook: {
    id: (r) => r.text(15, DIGITS),
    forms: [
      (i) => `https://www.facebook.com/reel/${i}`,
      (i) => `https://m.facebook.com/watch/?v=${i}`,
      (i) => `https://www.facebook.com/page/videos/${i}/`,
      (i) => `https://fb.com/watch?v=${i}`,
      (i) => `https://m.facebook.com/story.php?story_fbid=${i}&id=1`,
    ],
  },
  xiaohongshu: {
    id: (r) => r.text(24, HEX),
    forms: [
      (i) => `https://www.xiaohongshu.com/explore/${i}`,
      (i) => `https://www.xiaohongshu.com/discovery/item/${i.toUpperCase()}`,
    ],
  },
  threads: {
    id: (r) => `D${r.text(10, CODE)}`,
    forms: [(i) => `https://www.threads.net/@u/post/${i}`, (i) => `https://www.threads.com/@u.v/post/${i}/`],
  },
  x: {
    id: (r) => r.text(19, DIGITS),
    forms: [
      (i) => `https://x.com/u/status/${i}`,
      (i) => `https://twitter.com/u/status/${i}`,
      (i) => `https://mobile.twitter.com/i/web/status/${i}`,
      (i) => `https://x.com/u/status/${i}/video/1`,
    ],
  },
  douyin: {
    id: (r) => r.text(19, DIGITS),
    forms: [
      (i) => `https://www.douyin.com/video/${i}`,
      (i) => `https://www.douyin.com/?modal_id=${i}`,
      (i) => `https://www.douyin.com/user/abc?modal_id=${i}`,
    ],
  },
};

// 真實分享會帶的參數,加上會誘導抽錯 id 的參數值。Instagram 的分享參數名一直換,放兩個沒見過的。
const EXTRA = [
  "igsh=MTc4Mm%3D%3D",
  "dmpr=bWxyeG12",
  "zzqx=a%2Fb",
  "utm_source=ig_web_copy_link",
  "mibextid=wwXIfr&rdid=abc",
  "_r=1&_t=8x",
  "s=20&t=abc",
  "si=XyZ",
  "xsec_token=AB%3D&xsec_source=app_share",
  "next=/reel/AAAAAAAAAAA",
  "redirect=/video/9999999999",
  "next=/shorts/AAAAAAAAAAA",
  "from=/videos/9999999999",
  "u=https%3A%2F%2Fa.com",
];
const WRAPPERS = [
  "l.facebook.com/l.php",
  "lm.facebook.com/l.php",
  "m.facebook.com/l.php",
  "l.instagram.com/",
  "lm.instagram.com/",
  "l.messenger.com/l.php",
];

function shared(r: Random, url: string): string {
  const [path, query] = url.split("?") as [string, string?];
  const params = query ? [query] : [];
  for (let n = Math.floor(r.next() * 3); n > 0; n--) params.push(r.pick(EXTRA));
  if (r.next() < 0.5) params.reverse();
  let out = params.length ? `${path}?${params.join("&")}` : path;
  if (r.next() < 0.2) out = out.replace("https://", "http://");
  if (r.next() < 0.1) out = out.replace(/\/\/[^/]+/, (host) => host.toUpperCase());
  if (r.next() < 0.2) out += `#${r.pick(["comments", "/video/1", "?v=2", "modal_id=3"])}`;
  if (r.next() < 0.2) out = `https://${r.pick(WRAPPERS)}?u=${encodeURIComponent(out)}&h=AT0`;
  return out;
}

const message = (r: Random, url: string): string =>
  r.pick(["", "看這個 ", "(", "「", "第一行\n"]) + url + r.pick(["", " 好笑", "。很好笑", ")", "」", ",備註", "\n下一行", "!!"]);

const keyOf = (text: string): string => groupKey(cleanUrl(parseMessage({ text }).rawUrl).cleanUrl);

describe("去重規則:亂數網址", () => {
  for (const [name, { id, forms }] of Object.entries(SHAPES)) {
    it(`${name}:同一支影片永遠同一把鍵,不同影片永遠不同鍵`, () => {
      const r = random(65);
      const wrong: string[] = [];
      const owner = new Map<string, string>();
      for (let n = 0; n < ROUNDS; n++) {
        const video = id(r);
        const canonical = groupKey(forms[0]!(video));
        const holder = owner.get(canonical);
        if (holder !== undefined && holder !== video) wrong.push(`${video} 和 ${holder} 撞成 ${canonical}`);
        owner.set(canonical, video);
        const text = message(r, shared(r, r.pick(forms)(video)));
        const key = keyOf(text);
        if (key !== canonical) wrong.push(`${JSON.stringify(text)} → ${key},應為 ${canonical}`);
      }
      expect(wrong.slice(0, 5)).toEqual([]);
      expect(owner.size).toBe(ROUNDS); // 每支都有自己的鍵
    });
  }

  it("清過的連結再清一次不會變(表裡的連結會被重新計算)", () => {
    const r = random(7);
    const shapes = Object.values(SHAPES);
    const wrong: string[] = [];
    for (let n = 0; n < ROUNDS * 4; n++) {
      const shape = r.pick(shapes);
      const url = shared(r, r.pick(shape.forms)(shape.id(r)));
      const once = cleanUrl(url).cleanUrl;
      if (cleanUrl(once).cleanUrl !== once) wrong.push(`${url} → ${once}`);
    }
    expect(wrong.slice(0, 5)).toEqual([]);
  });
});
