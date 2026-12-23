import type { Locator } from '@playwright/test';

/**
 * Does the chosen pill read? The contrast (WCAG, 1 to 21) between its words' colour and what is really drawn behind them.
 * The pill is clear glass (web/src/styles/glass-lit.css): its background colour alone says nothing, what shows through it counts too.
 * So the pill is photographed, and the ground is its middle pixel by brightness (the words themselves cover far less than half of it).
 */
export async function inkContrast(pill: Locator): Promise<number> {
  const png = (await pill.screenshot({ animations: 'disabled' })).toString('base64');
  return pill.evaluate(async (el, data) => {
    const img = new Image();
    img.src = `data:image/png;base64,${data}`;
    await img.decode();
    const cv = Object.assign(document.createElement('canvas'), { width: img.width, height: img.height });
    const cx = cv.getContext('2d')!;
    cx.drawImage(img, 0, 0);
    const px = cx.getImageData(0, 0, cv.width, cv.height).data;
    const lum = (r: number, g: number, b: number) => {
      const [x, y, z] = [r, g, b].map((v) => (v / 255 <= 0.04045 ? v / 255 / 12.92 : ((v / 255 + 0.055) / 1.055) ** 2.4));
      return 0.2126 * x! + 0.7152 * y! + 0.0722 * z!;
    };
    const all: number[] = [];
    for (let i = 0; i < px.length; i += 4) all.push(lum(px[i]!, px[i + 1]!, px[i + 2]!));
    all.sort((a, b) => a - b);
    const ground = all[Math.floor(all.length / 2)]!;
    const [r, g, b] = getComputedStyle(el).color.match(/[\d.]+/g)!.map(Number);
    const ink = lum(r!, g!, b!);
    return (Math.max(ink, ground) + 0.05) / (Math.min(ink, ground) + 0.05);
  }, png);
}
