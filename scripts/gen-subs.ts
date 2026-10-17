// Test subtitles for the mock reel: a PGS (.sup) bitmap track and a styled ASS track (round 3).
//   npx tsx scripts/gen-subs.ts
import { writeFileSync } from 'node:fs';
import { encodePgs } from '../shared/subs/pgs';

// a 480×64 bitmap: white rounded box with a dark border and three "word" blocks (palette 0 = transparent)
const W = 480;
const H = 64;
const idx = new Uint8Array(W * H);
for (let y = 0; y < H; y++)
  for (let x = 0; x < W; x++) {
    const edge = x < 3 || y < 3 || x >= W - 3 || y >= H - 3;
    const word = y > 20 && y < 44 && ((x > 40 && x < 150) || (x > 180 && x < 300) || (x > 330 && x < 440));
    idx[y * W + x] = edge ? 2 : word ? 2 : 1;
  }
const palette: [number, number, number, number][] = [
  [16, 128, 128, 0], // transparent
  [235, 128, 128, 230], // white
  [16, 128, 128, 255], // black
];
const events = [
  { start: 2, end: 14, x: 720, y: 900, width: W, height: H, idx, palette },
  { start: 18, end: 58, x: 720, y: 900, width: W, height: H, idx, palette },
];
writeFileSync('web/src/assets/media/reel.en.sup', encodePgs(events));

const ass = `[Script Info]
Title: evsiu Cinema test reel (styled)
ScriptType: v4.00+
PlayResX: 1920
PlayResY: 1080
WrapStyle: 0

[V4+ Styles]
Format: Name, Fontname, Fontsize, PrimaryColour, SecondaryColour, OutlineColour, BackColour, Bold, Italic, Underline, StrikeOut, ScaleX, ScaleY, Spacing, Angle, BorderStyle, Outline, Shadow, Alignment, MarginL, MarginR, MarginV, Encoding
Style: Default,Arial,64,&H0000E6FF,&H000000FF,&H00000000,&H64000000,-1,0,0,0,100,100,0,0,1,4,2,2,60,60,80,1
Style: Sign,Arial,48,&H00FFFFFF,&H000000FF,&H00402010,&H00000000,0,-1,0,0,100,100,2,0,1,3,0,8,60,60,60,1

[Events]
Format: Layer, Start, End, Style, Name, MarginL, MarginR, MarginV, Effect, Text
Dialogue: 0,0:00:02.00,0:00:58.00,Default,,0,0,0,,{\\fad(300,300)}Every line on the map ends somewhere.
Dialogue: 1,0:00:05.00,0:00:30.00,Sign,,0,0,0,,{\\pos(960,120)}MERIDIAN STATION · 4 KM
`;
writeFileSync('web/src/assets/media/reel.en.ass', ass);
console.log('wrote reel.en.sup and reel.en.ass');
