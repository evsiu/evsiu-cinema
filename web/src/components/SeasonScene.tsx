// Fun, flat, cartoon-style scenes for the season tile (Halloween pumpkins and bats, a Christmas tree under snow, a
// summer beach …). Drawn in SVG: nothing to download, nothing stored, crisp at any size. One scene per theme; the
// tile puts its frosted label plate over the lower part, so the busy parts of every scene sit up and to the sides.
import { useId } from 'react';
import type { SeasonTheme } from '../../../shared/catalog/collections';

const Stars = ({ pts, fill = '#fff' }: { pts: [number, number, number][]; fill?: string }) => (
  <>
    {pts.map(([x, y, r], i) => (
      <path key={i} d={`M${x} ${y - r}L${x + r * 0.28} ${y - r * 0.28}L${x + r} ${y}L${x + r * 0.28} ${y + r * 0.28}L${x} ${y + r}L${x - r * 0.28} ${y + r * 0.28}L${x - r} ${y}L${x - r * 0.28} ${y - r * 0.28}Z`} fill={fill} opacity={0.9} />
    ))}
  </>
);

const Heart = ({ x, y, s, fill, o = 1 }: { x: number; y: number; s: number; fill: string; o?: number }) => (
  <path transform={`translate(${x} ${y}) scale(${s})`} d="M0 6C-9-2-4-10 0-4 4-10 9-2 0 6Z" fill={fill} opacity={o} />
);

const Bat = ({ x, y, s = 1 }: { x: number; y: number; s?: number }) => (
  <path transform={`translate(${x} ${y}) scale(${s})`} d="M0 0C-4-6-10-6-16-2-13-2-11 0-10 3-7 1-4 2-2 5L0 3 2 5C4 2 7 1 10 3 11 0 13-2 16-2 10-6 4-6 0 0Z" fill="#14081f" />
);

function Scene({ theme, g }: { theme: SeasonTheme; g: string }) {
  switch (theme) {
    case 'halloween':
      return (
        <>
          <rect width="320" height="180" fill={g} />
          <circle cx="238" cy="58" r="34" fill="#ffe9a8" />
          <circle cx="228" cy="50" r="6" fill="#f3d37a" opacity="0.7" />
          <circle cx="248" cy="68" r="4" fill="#f3d37a" opacity="0.7" />
          <Bat x={196} y={40} s={1.1} />
          <Bat x={270} y={26} s={0.8} />
          <Bat x={150} y={64} s={0.7} />
          <Stars pts={[[30, 24, 5], [78, 14, 3], [120, 34, 4], [300, 90, 3]]} fill="#ffd9a0" />
          <path d="M0 150C60 128 120 140 180 132S280 126 320 140V180H0Z" fill="#1a0b2e" />
          <path d="M20 140l4-30 6 10 6-14 6 14 6-10 4 30Z" fill="#0f0618" />
          <rect x="30" y="122" width="5" height="9" fill="#ffcf5a" />
          <g>
            <ellipse cx="62" cy="150" rx="26" ry="21" fill="#ff7a18" />
            <path d="M62 129c-3-8 0-11 4-12" stroke="#3c7a2a" strokeWidth="4" fill="none" strokeLinecap="round" />
            <path d="M46 144l6-7 4 8zM78 144l-6-7-4 8zM48 158q14 10 28 0l-4-4-4 4-4-4-4 4-4-4z" fill="#2a1200" />
          </g>
          <g transform="translate(36 0)">
            <path d="M232 160c0-22 8-34 20-34s20 12 20 34l-6-5-5 5-5-5-5 5-5-5-5 5-4-5z" fill="#f4f1ff" />
            <circle cx="245" cy="143" r="3" fill="#2a1a4a" />
            <circle cx="259" cy="143" r="3" fill="#2a1a4a" />
            <ellipse cx="252" cy="152" rx="3" ry="4" fill="#2a1a4a" />
          </g>
        </>
      );
    case 'harvest':
      return (
        <>
          <rect width="320" height="180" fill={g} />
          <circle cx="250" cy="72" r="30" fill="#ffd27a" opacity="0.9" />
          <path d="M0 140C70 118 130 130 200 124S290 120 320 134V180H0Z" fill="#7a3a12" />
          <path d="M0 158C80 144 140 152 220 146S300 146 320 152V180H0Z" fill="#4f2308" />
          <rect x="56" y="82" width="9" height="62" rx="3" fill="#4b2a14" />
          <circle cx="60" cy="70" r="34" fill="#e0701a" />
          <circle cx="36" cy="82" r="22" fill="#c9421a" />
          <circle cx="86" cy="80" r="24" fill="#f2a22a" />
          <g fill="#d9541c">
            <path d="M150 20l8 6-3 9-9-2z" /><path d="M190 48l9 5-2 9-10-3z" fill="#f2a22a" /><path d="M120 66l8 5-3 8-9-2z" fill="#b2381a" />
            <path d="M282 30l8 6-3 9-9-2z" fill="#f2a22a" /><path d="M214 14l8 6-3 9-9-2z" fill="#b2381a" />
          </g>
          <g transform="translate(58 0)">
            <ellipse cx="226" cy="150" rx="28" ry="22" fill="#f08a1c" />
            <path d="M226 128c-2-7 1-10 5-11" stroke="#3c7a2a" strokeWidth="4" fill="none" strokeLinecap="round" />
            <path d="M210 150q16-14 32 0" stroke="#c46a12" strokeWidth="2" fill="none" />
          </g>
        </>
      );
    case 'autumn':
      return (
        <>
          <rect width="320" height="180" fill={g} />
          <circle cx="262" cy="44" r="22" fill="#ffe2a0" opacity="0.85" />
          <path d="M0 150C80 132 150 146 230 138S300 136 320 144V180H0Z" fill="#6b3416" />
          <path d="M0 168C90 156 160 166 240 160S300 160 320 164V180H0Z" fill="#43200c" />
          <path d="M70 150V96M70 112l-20-18M70 104l22-20M70 124l-14-10" stroke="#3a1c0a" strokeWidth="5" strokeLinecap="round" fill="none" />
          {[[44, 88, '#e0701a'], [96, 78, '#c9421a'], [60, 70, '#f2a22a'], [84, 98, '#d9541c'], [38, 106, '#f2a22a']].map(([x, y, c], i) => (
            <path key={i} d={`M${x} ${(y as number) - 9}c8 4 12 10 0 18-12-8-8-14 0-18Z`} fill={c as string} />
          ))}
          {[[150, 30, 20], [190, 62, -30], [226, 24, 40], [286, 84, -10], [120, 92, 60], [206, 112, -50], [260, 124, 25]].map(([x, y, r], i) => (
            <path key={i} transform={`translate(${x} ${y}) rotate(${r})`} d="M0-8c7 4 10 9 0 16-10-7-7-12 0-16Z" fill={['#f2a22a', '#d9541c', '#c9421a'][i % 3]} />
          ))}
        </>
      );
    case 'blossom':
      return (
        <>
          <rect width="320" height="180" fill={g} />
          <path d="M-10 60C60 70 120 40 210 52S300 40 330 30" stroke="#6a4a3a" strokeWidth="6" fill="none" strokeLinecap="round" />
          <path d="M120 56l-4-26M180 50l6-24M240 48l-2-20" stroke="#6a4a3a" strokeWidth="3" fill="none" strokeLinecap="round" />
          {[[116, 28], [186, 24], [238, 26], [60, 66], [150, 52], [284, 36], [210, 56]].map(([x, y], i) => (
            <g key={i}>
              {[0, 72, 144, 216, 288].map((a) => <ellipse key={a} cx={x as number} cy={(y as number) - 6} rx="5" ry="7" fill={i % 2 ? '#ffb3cf' : '#ff94b8'} transform={`rotate(${a} ${x} ${y})`} />)}
              <circle cx={x as number} cy={y as number} r="2.6" fill="#ffd34d" />
            </g>
          ))}
          <path d="M0 150C80 134 150 146 230 138S300 136 320 144V180H0Z" fill="#9adf8a" />
          <path d="M0 168C90 156 160 166 240 160S300 160 320 164V180H0Z" fill="#6cc268" />
          {[[40, 110, 20], [100, 120, -25], [212, 100, 40], [270, 118, -15], [160, 130, 70]].map(([x, y, r], i) => (
            <ellipse key={i} cx={x} cy={y} rx="4" ry="2.4" fill="#ffc0d8" transform={`rotate(${r} ${x} ${y})`} />
          ))}
        </>
      );
    case 'ocean':
      return (
        <>
          <rect width="320" height="180" fill={g} />
          <circle cx="258" cy="40" r="20" fill="#ffe9a8" opacity="0.9" />
          <path d="M0 100C40 92 80 108 120 100S200 92 240 100S300 108 320 100V180H0Z" fill="#12608c" />
          <path d="M150 100c8-24 22-34 34-36-4 12-2 24 4 36Z" fill="#33485a" />
          <path d="M0 126C40 118 80 134 120 126S200 118 240 126S300 134 320 126V180H0Z" fill="#0d4a72" />
          <path d="M0 154C40 146 80 162 120 154S200 146 240 154S300 162 320 154V180H0Z" fill="#0a3a5c" />
          <path d="M20 112q20-8 40 0M200 118q18-8 36 0" stroke="#bfe9ff" strokeWidth="2" fill="none" strokeLinecap="round" opacity="0.7" />
        </>
      );
    case 'christmas':
      return (
        <>
          <rect width="320" height="180" fill={g} />
          <Stars pts={[[28, 22, 4], [90, 40, 3], [150, 16, 5], [290, 28, 4], [248, 66, 3]]} />
          <path d="M0 150C70 134 130 146 200 138S290 134 320 144V180H0Z" fill="#f4f8ff" />
          <path d="M0 166C90 154 150 164 230 158S300 158 320 162V180H0Z" fill="#dfe9fa" />
          <g transform="translate(-70 0)">
          <path d="M92 138 112 96 100 98 120 60 108 62 128 24 148 62 136 60 156 98 144 96 164 138Z" fill="#1f8a4c" />
          <path d="M104 138 128 104 152 138Z" fill="#17703c" />
          <rect x="121" y="138" width="14" height="14" fill="#6b3c1a" />
          <path d="M128 12l3 8 8 .5-6 5 2 8-7-4-7 4 2-8-6-5 8-.5Z" fill="#ffd34d" />
          <circle cx="116" cy="84" r="4" fill="#ff4d4d" /><circle cx="138" cy="106" r="4.5" fill="#ffd34d" /><circle cx="112" cy="118" r="4.5" fill="#4da6ff" />
          <circle cx="142" cy="78" r="3.5" fill="#4da6ff" /><circle cx="128" cy="62" r="3.5" fill="#ff4d4d" /><circle cx="150" cy="128" r="4" fill="#ff4d4d" />
          </g>
          <g transform="translate(42 0)">
          <rect x="200" y="132" width="34" height="26" rx="3" fill="#d6283a" /><rect x="214" y="132" width="6" height="26" fill="#ffd34d" /><path d="M217 132c-8-10-18-4-10 0M217 132c8-10 18-4 10 0" stroke="#ffd34d" strokeWidth="3" fill="none" />
          <rect x="240" y="142" width="26" height="20" rx="3" fill="#2a7bd9" /><rect x="250" y="142" width="6" height="20" fill="#fff" />
          </g>
          <g fill="#fff" opacity="0.9"><circle cx="40" cy="60" r="2" /><circle cx="70" cy="100" r="2" /><circle cx="190" cy="40" r="2" /><circle cx="270" cy="100" r="2" /><circle cx="300" cy="60" r="2" /><circle cx="20" cy="120" r="2" /><circle cx="180" cy="90" r="2" /></g>
        </>
      );
    case 'newyear':
      return (
        <>
          <rect width="320" height="180" fill={g} />
          {[[80, 60, '#ffd34d'], [170, 38, '#ff6bb5'], [250, 70, '#5bd1ff'], [40, 120, '#9bff8a']].map(([x, y, c], i) => (
            <g key={i} stroke={c as string} strokeWidth="2.5" strokeLinecap="round">
              {Array.from({ length: 12 }, (_, k) => {
                const a = (k / 12) * Math.PI * 2;
                const cx = x as number;
                const cy = y as number;
                return <line key={k} x1={cx + Math.cos(a) * 8} y1={cy + Math.sin(a) * 8} x2={cx + Math.cos(a) * 24} y2={cy + Math.sin(a) * 24} />;
              })}
              <circle cx={x as number} cy={y as number} r="3" fill={c as string} stroke="none" />
            </g>
          ))}
          <Stars pts={[[130, 100, 4], [210, 120, 5], [290, 30, 3], [20, 40, 3]]} fill="#ffe9a8" />
          <g opacity="0.95">
            <rect x="60" y="150" width="6" height="3" fill="#ff6bb5" transform="rotate(20 60 150)" /><rect x="120" y="140" width="6" height="3" fill="#5bd1ff" transform="rotate(-30 120 140)" />
            <rect x="200" y="152" width="6" height="3" fill="#ffd34d" transform="rotate(40 200 152)" /><rect x="270" y="144" width="6" height="3" fill="#9bff8a" transform="rotate(-10 270 144)" />
          </g>
          <path d="M0 170C80 160 160 168 240 162S300 164 320 166V180H0Z" fill="#0a0f2a" />
        </>
      );
    case 'valentine':
      return (
        <>
          <rect width="320" height="180" fill={g} />
          <Heart x={70} y={60} s={5} fill="#ff5c8a" />
          <Heart x={150} y={40} s={3.4} fill="#ffb3c8" />
          <Heart x={240} y={64} s={6.4} fill="#e8265a" />
          <Heart x={290} y={26} s={2.4} fill="#fff" o={0.8} />
          <Heart x={30} y={30} s={2.2} fill="#fff" o={0.8} />
          <Heart x={196} y={116} s={2.8} fill="#ffd1dc" o={0.9} />
          <Heart x={110} y={110} s={3} fill="#ff8fb0" />
          <Heart x={20} y={118} s={2.6} fill="#ffd1dc" o={0.9} />
          <path d="M70 120l14-10 10 6 14-14" stroke="#fff" strokeWidth="0" fill="none" />
          <Stars pts={[[180, 22, 4], [60, 96, 3], [280, 110, 3]]} />
        </>
      );
    case 'heritage':
      return (
        <>
          <rect width="320" height="180" fill={g} />
          <g opacity="0.35" stroke="#ffd34d" strokeWidth="3">
            {Array.from({ length: 14 }, (_, k) => {
              const a = Math.PI + (k / 13) * Math.PI;
              return <line key={k} x1={160 + Math.cos(a) * 40} y1={150 + Math.sin(a) * 40} x2={160 + Math.cos(a) * 190} y2={150 + Math.sin(a) * 190} />;
            })}
          </g>
          <circle cx="160" cy="150" r="48" fill="#ffd34d" />
          <circle cx="160" cy="150" r="34" fill="#e0701a" />
          <Stars pts={[[160, 74, 12], [60, 60, 6], [262, 52, 6]]} fill="#fff" />
          <rect x="0" y="150" width="320" height="30" fill="#1a1204" />
          <g>{[0, 1, 2, 3, 4, 5, 6, 7].map((k) => <path key={k} d={`M${k * 44} 180l22-22 22 22Z`} fill={['#c8372d', '#ffd34d', '#1f8a4c'][k % 3]} />)}</g>
        </>
      );
    case 'awards':
      return (
        <>
          <rect width="320" height="180" fill={g} />
          <path d="M60 180L100 0H130L110 180Z" fill="#ffe9a8" opacity="0.16" />
          <path d="M260 180L220 0H190L210 180Z" fill="#ffe9a8" opacity="0.16" />
          <path d="M160 180L140 0H180Z" fill="#fff" opacity="0.1" />
          <Stars pts={[[40, 40, 6], [286, 36, 6], [90, 96, 3], [236, 100, 3], [160, 26, 4]]} fill="#ffd34d" />
          <path d="M138 142h44v8h-44zM148 126h24v16h-24z" fill="#c99a1e" />
          <path d="M146 54h28v36c0 10-6 18-14 18s-14-8-14-18Z" fill="#ffd34d" />
          <path d="M146 62c-12 0-14 14-4 20M174 62c12 0 14 14 4 20" stroke="#ffd34d" strokeWidth="4" fill="none" strokeLinecap="round" />
          <rect x="154" y="106" width="12" height="22" fill="#ffd34d" />
          <path d="M0 160L320 160V180H0Z" fill="#7a0f1f" />
          <path d="M0 160h320" stroke="#ffd34d" strokeWidth="2" />
        </>
      );
    case 'spring':
      return (
        <>
          <rect width="320" height="180" fill={g} />
          <circle cx="262" cy="46" r="26" fill="#fff6b0" />
          <path d="M0 148C80 128 150 142 230 134S300 130 320 140V180H0Z" fill="#7bd36a" />
          <path d="M0 166C90 154 160 164 240 158S300 158 320 162V180H0Z" fill="#4fb04a" />
          {[[22, 136, '#ff8fb0'], [62, 142, '#ffd34d'], [258, 142, '#fff'], [298, 136, '#c79bff']].map(([x, y, c], i) => (
            <g key={i}>
              <path d={`M${x} ${y}v20`} stroke="#2f8a3a" strokeWidth="3" />
              {[0, 72, 144, 216, 288].map((a) => <ellipse key={a} cx={x as number} cy={(y as number) - 7} rx="4" ry="6" fill={c as string} transform={`rotate(${a} ${x} ${y})`} />)}
              <circle cx={x as number} cy={y as number} r="3" fill="#ffb02a" />
            </g>
          ))}
          <g>
            <path d="M120 60c10-12 26-6 20 6-6 4-14 4-20-6ZM120 60c-10-12-26-6-20 6 6 4 14 4 20-6Z" fill="#ff9acb" />
            <path d="M120 60v10" stroke="#5a3a6a" strokeWidth="2" />
          </g>
          <g fill="#ffd1e6"><circle cx="40" cy="30" r="4" /><circle cx="60" cy="52" r="3" /><circle cx="196" cy="24" r="4" /><circle cx="300" cy="100" r="3" /></g>
        </>
      );
    case 'pride':
      return (
        <>
          <rect width="320" height="180" fill={g} />
          {['#e8265a', '#ff8a1c', '#ffd34d', '#2fbf6a', '#2a8bff', '#8a4dff'].map((c, i) => (
            <path key={c} d={`M${-10 + i * 12} 160A${170 - i * 12} ${170 - i * 12} 0 0 1 ${330 - i * 12} 160`} stroke={c} strokeWidth="12" fill="none" />
          ))}
          <ellipse cx="60" cy="156" rx="46" ry="18" fill="#fff" /><ellipse cx="96" cy="150" rx="30" ry="16" fill="#fff" /><ellipse cx="30" cy="160" rx="30" ry="14" fill="#f2f5ff" />
          <ellipse cx="262" cy="156" rx="46" ry="18" fill="#fff" /><ellipse cx="228" cy="150" rx="30" ry="16" fill="#fff" /><ellipse cx="292" cy="160" rx="30" ry="14" fill="#f2f5ff" />
          <Stars pts={[[160, 120, 6], [120, 130, 3], [200, 132, 3]]} fill="#fff" />
        </>
      );
    case 'summer':
      return (
        <>
          <rect width="320" height="180" fill={g} />
          <circle cx="258" cy="48" r="28" fill="#ffe14d" />
          <g stroke="#ffe14d" strokeWidth="4" strokeLinecap="round">{Array.from({ length: 10 }, (_, k) => {
            const a = (k / 10) * Math.PI * 2;
            return <line key={k} x1={258 + Math.cos(a) * 36} y1={48 + Math.sin(a) * 36} x2={258 + Math.cos(a) * 46} y2={48 + Math.sin(a) * 46} />;
          })}</g>
          <path d="M0 112c20-8 40 8 60 0s40 8 60 0 40 8 60 0 40 8 60 0 40 8 60 0V180H0Z" fill="#2fb7e8" />
          <path d="M0 128c20-8 40 8 60 0s40 8 60 0 40 8 60 0 40 8 60 0 40 8 60 0V180H0Z" fill="#1a96d0" />
          <path d="M0 154c60-10 120 0 200-6s100-4 120 0V180H0Z" fill="#f7d58a" />
          <path d="M74 150c4-30 2-52-6-72" stroke="#7a4a1a" strokeWidth="6" fill="none" strokeLinecap="round" />
          <path d="M68 78c-16-16-34-10-42 4 14-8 26-6 42-4ZM68 78c14-18 34-14 44-2-14-6-26-4-44 2ZM68 78c-4-18 8-30 24-30-12 8-14 18-24 30ZM68 78c-12-8-26-6-34-22 14 6 22 10 34 22Z" fill="#2fa84a" />
          <g transform="translate(62 0)">
            <path d="M210 150l18-34 18 34Z" fill="#ff5c5c" /><path d="M228 116v36" stroke="#7a4a1a" strokeWidth="3" />
            <path d="M210 150q18-10 36 0" fill="#fff" opacity="0.9" />
          </g>
          <circle cx="256" cy="158" r="8" fill="#ff6bb5" /><path d="M248 158h16M256 150v16" stroke="#fff" strokeWidth="3" />
        </>
      );
    case 'patriotic':
      return (
        <>
          <rect width="320" height="180" fill={g} />
          <g stroke="#fff" strokeWidth="3" strokeLinecap="round" opacity="0.95">
            <path d="M70 60l0-26M70 60l-18-18M70 60l18-18M70 60l-26 0M70 60l26 0M70 60l-18 18M70 60l18 18" />
            <path d="M250 50l0-20M250 50l-14-14M250 50l14-14M250 50l-20 0M250 50l20 0M250 50l-14 14M250 50l14 14" stroke="#ffd34d" />
          </g>
          <Stars pts={[[150, 28, 7], [190, 70, 5], [112, 90, 5], [285, 96, 6]]} fill="#fff" />
          <path d="M0 150h320v30H0z" fill="#b22234" /><path d="M0 160h320v6H0zM0 172h320v6H0z" fill="#fff" />
          <rect x="0" y="150" width="110" height="16" fill="#1b2f6b" /><Stars pts={[[14, 158, 3], [38, 158, 3], [62, 158, 3], [86, 158, 3]]} />
        </>
      );
    case 'lunar':
      return (
        <>
          <rect width="320" height="180" fill={g} />
          {[[62, 52], [150, 34], [248, 56]].map(([x, y], i) => (
            <g key={i}>
              <path d={`M${x} ${y - 30}v14`} stroke="#ffd34d" strokeWidth="2" />
              <ellipse cx={x} cy={y} rx="22" ry="18" fill="#e0262a" stroke="#ffd34d" strokeWidth="2" />
              <path d={`M${x - 8} ${y - 16}q-6 16 0 32M${x + 8} ${y - 16}q6 16 0 32`} stroke="#ffd34d" strokeWidth="1.5" fill="none" />
              <path d={`M${x} ${y + 18}v18M${x - 5} ${y + 18}v14M${x + 5} ${y + 18}v14`} stroke="#ffd34d" strokeWidth="2" strokeLinecap="round" />
            </g>
          ))}
          <Stars pts={[[105, 100, 6], [205, 112, 7], [30, 118, 4], [292, 120, 5]]} fill="#ffd34d" />
        </>
      );
    case 'lights':
      return (
        <>
          <rect width="320" height="180" fill={g} />
          <Stars pts={[[40, 34, 6], [280, 40, 7], [160, 22, 5], [90, 80, 4], [236, 88, 4]]} fill="#ffe9a8" />
          {[0, 1, 2, 3, 4, 5, 6, 7, 8].map((i) => {
            const x = 56 + i * 26;
            const mid = i === 4;
            return (
              <g key={i}>
                <rect x={x - 4} y={mid ? 70 : 88} width="8" height={mid ? 50 : 32} rx="2" fill="#f4e7c8" />
                <path d={`M${x} ${mid ? 52 : 70}c-7 7-6 14 0 16 6-2 7-9 0-16Z`} fill="#ffb21a" /><path d={`M${x} ${mid ? 60 : 78}c-3 3-3 6 0 7 3-1 3-4 0-7Z`} fill="#fff4b0" />
              </g>
            );
          })}
          <path d="M44 120h232l-12 16H56Z" fill="#c9a14a" />
        </>
      );
    case 'diya':
      return (
        <>
          <rect width="320" height="180" fill={g} />
          <Stars pts={[[40, 30, 5], [280, 38, 6], [160, 20, 4], [96, 62, 3], [232, 70, 4]]} fill="#ffd9a0" />
          <g fill="none" stroke="#ffd9a0" strokeWidth="1.6" opacity="0.28"><circle cx="160" cy="150" r="46" /><circle cx="160" cy="150" r="32" /><circle cx="160" cy="150" r="18" /><path d="M160 104v92M114 150h92M127 117l66 66M193 117l-66 66" /></g>
          {[0, 1, 2, 3, 4].map((i) => {
            const x = 52 + i * 54;
            return (
              <g key={i}>
                <path d={`M${x - 17} 124q17 22 34 0Z`} fill="#b5532a" /><path d={`M${x - 17} 124h34`} stroke="#e0914a" strokeWidth="2" />
                <path d={`M${x} 122c-9-9-7-20 0-30 7 10 9 21 0 30Z`} fill="#ffb21a" /><path d={`M${x} 120c-4-4-3-9 0-14 3 5 4 10 0 14Z`} fill="#fff4b0" />
              </g>
            );
          })}
        </>
      );
    case 'seder':
      return (
        <>
          <rect width="320" height="180" fill={g} />
          <Stars pts={[[40, 34, 5], [282, 40, 5], [160, 24, 4]]} fill="#f4e7c8" />
          <g transform="translate(0 -24)">
          <ellipse cx="160" cy="112" rx="104" ry="34" fill="#e8dcc0" /><ellipse cx="160" cy="112" rx="88" ry="26" fill="none" stroke="#b79b5a" strokeWidth="2" />
          {[[160, 92], [124, 104], [196, 104], [134, 126], [186, 126], [160, 130]].map(([x, y], i) => (
            <circle key={i} cx={x} cy={y} r="10" fill={['#7a9b4a', '#c9a14a', '#6b4a2a', '#b5532a', '#e8e0c8', '#d9c36a'][i]} />
          ))}
          <path d="M70 66h40v22H70zM210 66h40v22h-40z" fill="#f4e7c8" opacity="0.9" /><path d="M78 72h24M78 78h24M218 72h24M218 78h24" stroke="#c9b27a" strokeWidth="1.6" />
          </g>
        </>
      );
    case 'crescent':
      return (
        <>
          <rect width="320" height="180" fill={g} />
          <circle cx="232" cy="64" r="36" fill="#f6e3a4" /><circle cx="248" cy="56" r="32" fill="#14305a" />
          <Stars pts={[[270, 104, 8], [60, 40, 5], [130, 76, 4], [180, 30, 5], [30, 100, 4]]} fill="#f6e3a4" />
          <g transform="translate(86 96)"><path d="M0 -6v-10" stroke="#f6e3a4" strokeWidth="3" /><path d="M-14 0q14-22 28 0v30h-28Z" fill="#e8b84a" stroke="#f6e3a4" strokeWidth="2" /><path d="M-8 6v22M0 4v26M8 6v22" stroke="#7a4a10" strokeWidth="2" /></g>
          <path d="M0 150q40-20 80-6t90-6 90 8 60-6v40H0Z" fill="#0c1f3d" />
        </>
      );
    case 'sports':
      return (
        <>
          <rect width="320" height="180" fill={g} />
          <g stroke="#fff" strokeWidth="2" opacity="0.7"><path d="M0 120L320 120" /><path d="M160 120L160 180" /><ellipse cx="160" cy="150" rx="46" ry="14" fill="none" /></g>
          <g fill="#e9eef7"><rect x="34" y="34" width="6" height="86" /><rect x="280" y="34" width="6" height="86" /><rect x="24" y="22" width="26" height="14" rx="2" /><rect x="270" y="22" width="26" height="14" rx="2" /></g>
          <g fill="#fff6c8" opacity="0.9"><circle cx="30" cy="29" r="2.5" /><circle cx="37" cy="29" r="2.5" /><circle cx="44" cy="29" r="2.5" /><circle cx="276" cy="29" r="2.5" /><circle cx="283" cy="29" r="2.5" /><circle cx="290" cy="29" r="2.5" /></g>
          <g transform="translate(176 66)"><circle r="20" fill="#f4f4f0" stroke="#1a1a22" strokeWidth="2" /><path d="M0-20v40M-20 0h40M-14-14q14 14 28 0M-14 14q14-14 28 0" stroke="#1a1a22" strokeWidth="1.6" fill="none" /></g>
        </>
      );
    case 'winter':
      return (
        <>
          <rect width="320" height="180" fill={g} />
          <g stroke="#fff" strokeWidth="2" strokeLinecap="round" opacity="0.95">
            {[[50, 40, 9], [150, 28, 7], [250, 52, 10], [100, 86, 6], [290, 100, 7]].map(([x, y, r], i) => (
              <path key={i} d={`M${x - r} ${y}h${r * 2}M${x} ${y - r}v${r * 2}M${x - r * 0.7} ${y - r * 0.7}l${r * 1.4} ${r * 1.4}M${x + r * 0.7} ${y - r * 0.7}l${-r * 1.4} ${r * 1.4}`} />
            ))}
          </g>
          <path d="M0 140q60-20 120-8t110 0 90-8v56H0Z" fill="#f5fbff" />
          {[[60, 134], [250, 130]].map(([x, y], i) => (
            <g key={i}><path d={`M${x} ${y - 52}l-20 40h40Z`} fill="#2f6b4f" /><path d={`M${x} ${y - 36}l-26 38h52Z`} fill="#3b805f" /><path d={`M${x} ${y - 52}l-9 14h18Z`} fill="#fff" /></g>
          ))}
          <g transform="translate(296 120)"><circle cy="14" r="16" fill="#fff" /><circle cy="-6" r="11" fill="#fff" /><circle cx="-4" cy="-8" r="1.6" fill="#222" /><circle cx="4" cy="-8" r="1.6" fill="#222" /><path d="M0 -5l9 2-9 2Z" fill="#ff8a1a" /></g>
        </>
      );
    case 'blackfriday':
      // Stay Home: the couch, a lit screen, a blanket and popcorn; a price tag crossed out in the corner (the crowds are elsewhere)
      return (
        <>
          <rect width="320" height="180" fill={g} />
          <Stars pts={[[34, 28, 4], [92, 18, 3], [262, 24, 4], [298, 60, 3]]} fill="#ffd9a0" />
          <rect x="96" y="30" width="128" height="74" rx="6" fill="#0c0b12" stroke="#5b4a63" strokeWidth="3" />
          <rect x="104" y="38" width="112" height="58" rx="3" fill="#ffb066" opacity="0.9" />
          <path d="M146 54l30 13-30 13Z" fill="#fff6e6" />
          <rect x="148" y="104" width="24" height="6" fill="#3a3046" />
          <path d="M40 150v-34q0-14 14-14h212q14 0 14 14v34Z" fill="#7a3a2a" />
          <rect x="28" y="124" width="30" height="40" rx="10" fill="#a8523a" /><rect x="262" y="124" width="30" height="40" rx="10" fill="#a8523a" />
          <rect x="62" y="118" width="196" height="34" rx="10" fill="#c2674a" />
          <path d="M96 118q30-10 64 0t64 0v22q-32 8-64 0t-64 0Z" fill="#3b2f5e" opacity="0.95" />
          <g transform="translate(236 112)"><path d="M0 0h22l-3 28h-16Z" fill="#fff" /><path d="M2 0h4l-1 28H4ZM12 0h4l-1 28h-4Z" fill="#e0262a" /><circle cx="6" cy="-3" r="4" fill="#ffe9a8" /><circle cx="14" cy="-5" r="4.5" fill="#fff6d0" /><circle cx="20" cy="-2" r="3.5" fill="#ffe9a8" /></g>
          <g transform="translate(268 22) rotate(12)"><path d="M0 0h30l10 10-10 10H0Z" fill="#f5c518" /><circle cx="8" cy="10" r="2.5" fill="#15121f" /><path d="M-4 24L44 -4" stroke="#e0262a" strokeWidth="3" strokeLinecap="round" /></g>
          <rect y="156" width="320" height="24" fill="#0b0912" />
        </>
      );
    case 'family':
      return (
        <>
          <rect width="320" height="180" fill={g} />
          <Heart x={60} y={50} s={3.2} fill="#ffe3ea" o={0.9} /><Heart x={260} y={40} s={2.4} fill="#fff" o={0.8} /><Heart x={230} y={96} s={1.6} fill="#ffe3ea" o={0.7} /><Heart x={100} y={100} s={1.4} fill="#fff" o={0.7} />
          <g transform="translate(160 96)">
            <circle cx="-28" cy="-8" r="13" fill="#7a4a2a" /><path d="M-48 40q4-34 20-34t20 34Z" fill="#f08a8a" />
            <circle cx="6" cy="2" r="10" fill="#7a4a2a" /><path d="M-8 40q3-26 14-26t14 26Z" fill="#6aa6d8" />
            <circle cx="32" cy="12" r="8" fill="#7a4a2a" /><path d="M22 40q2-18 10-18t10 18Z" fill="#f4c542" />
          </g>
        </>
      );
    case 'earth':
      return (
        <>
          <rect width="320" height="180" fill={g} />
          <circle cx="224" cy="78" r="48" fill="#2a8fd0" /><path d="M200 52q14-6 22 4t-6 18-20 4-8-14ZM232 84q16-4 22 8t-10 22-18-6Z" fill="#4fae5a" />
          <path d="M60 140c0-30 22-48 50-50-2 30-22 52-50 50Z" fill="#3aa84a" /><path d="M60 140c14-20 28-34 50-50" stroke="#1f6b2e" strokeWidth="2" fill="none" />
          <path d="M20 160q60-26 120-8t110 0 70-6v34H20Z" fill="#2f7a3a" opacity="0.8" />
          <Stars pts={[[40, 40, 4], [160, 26, 3], [290, 150, 3]]} fill="#fff" />
        </>
      );
    case 'muertos':
      // Día de Muertos: papel picado strung across the top, marigolds below (its own scene: not Halloween's pumpkins)
      return (
        <>
          <rect width="320" height="180" fill={g} />
          <Stars pts={[[24, 70, 3], [300, 84, 3], [160, 76, 2.5]]} fill="#ffd9a0" />
          <path d="M-4 14Q160 34 324 14" stroke="#f4e6c8" strokeWidth="1.5" fill="none" />
          {(['#ff5a8a', '#ffb21a', '#5bd1c8', '#b38bd1', '#ff7a3a', '#7fd08a', '#ff5a8a'] as const).map((c, i) => {
            const x = 8 + i * 44;
            const y = 14 + Math.sin((i / 6) * Math.PI) * 18;
            return (
              <g key={i} transform={`translate(${x} ${y})`}>
                <path d="M0 0h32v30l-4-4-4 4-4-4-4 4-4-4-4 4-4-4-4 4Z" fill={c} opacity="0.92" />
                <circle cx="16" cy="12" r="4" fill="#2a0f3a" opacity="0.55" /><path d="M7 8h4M21 8h4M9 20h14" stroke="#2a0f3a" strokeWidth="1.6" opacity="0.5" strokeLinecap="round" />
              </g>
            );
          })}
          <path d="M0 152C70 140 140 148 210 142S290 140 320 148V180H0Z" fill="#3a1238" />
          {[[44, 140, 15], [80, 150, 11], [252, 142, 14], [288, 152, 10], [18, 158, 9]].map(([x, y, r], i) => (
            <g key={i}>
              {Array.from({ length: 10 }, (_, k) => <circle key={k} cx={x + Math.cos((k / 10) * Math.PI * 2) * r * 0.62} cy={y + Math.sin((k / 10) * Math.PI * 2) * r * 0.62} r={r * 0.42} fill={k % 2 ? '#ff9a1a' : '#ffb21a'} />)}
              <circle cx={x} cy={y} r={r * 0.32} fill="#e0701a" />
            </g>
          ))}
        </>
      );
    case 'shamrock':
      // St. Patrick's Day: green hills, shamrocks and a rainbow ending in a little pot of gold
      return (
        <>
          <rect width="320" height="180" fill={g} />
          <g fill="none" strokeWidth="7" opacity="0.85">
            {['#e8483c', '#f2a22a', '#f4d03f', '#5fb97a', '#4da6d8', '#8a6ad1'].map((c, i) => <path key={c} d={`M${184 + i * 7} 136A${136 - i * 7} ${100 - i * 7} 0 0 1 ${330} ${36 + i * 7}`} stroke={c} />)}
          </g>
          <path d="M0 138C70 118 140 132 210 124S290 122 320 130V180H0Z" fill="#3aa84a" />
          <path d="M0 160C90 146 160 156 240 150S300 150 320 154V180H0Z" fill="#23803a" />
          <g transform="translate(206 128)"><path d="M-12 0h24l-3 14h-18Z" fill="#1a1a1a" /><ellipse cx="0" cy="0" rx="13" ry="4" fill="#2a2a2a" /><circle cx="-5" cy="-3" r="3.4" fill="#ffd34d" /><circle cx="2" cy="-4" r="3.6" fill="#ffe27a" /><circle cx="7" cy="-2" r="3" fill="#ffd34d" /></g>
          {[[62, 52, 1.6], [120, 30, 1], [28, 96, 0.9], [292, 26, 0.9]].map(([x, y, s], i) => (
            <g key={i} transform={`translate(${x} ${y}) scale(${s})`} fill={i % 2 ? '#2f9a4a' : '#3fbf5c'}>
              {[0, 120, 240].map((a) => <path key={a} transform={`rotate(${a})`} d="M0 0C-12-4-14-18-6-20-2-21 0-17 0-15 0-17 2-21 6-20 14-18 12-4 0 0Z" />)}
              <path d="M0 0q4 10 10 16" stroke="#23803a" strokeWidth="2.4" fill="none" strokeLinecap="round" />
            </g>
          ))}
        </>
      );
    case 'galaxy':
      // May the 4th: a quiet starfield, a ringed planet and a shooting star (no film's imagery: just space)
      return (
        <>
          <rect width="320" height="180" fill={g} />
          <Stars pts={[[24, 20, 3], [70, 52, 2], [118, 16, 3.5], [150, 70, 2], [196, 24, 2.5], [300, 120, 3], [40, 120, 2], [276, 18, 2]]} fill="#e6ecff" />
          {[[90, 34], [176, 48], [230, 96], [12, 70], [310, 60], [130, 104]].map(([x, y], i) => <circle key={i} cx={x} cy={y} r="1.2" fill="#fff" opacity="0.8" />)}
          <ellipse cx="250" cy="62" rx="52" ry="11" fill="none" stroke="#f4d8a8" strokeWidth="3" transform="rotate(-14 250 62)" opacity="0.9" />
          <circle cx="250" cy="62" r="30" fill="#e8a25a" />
          <path d="M226 52q24 8 48 0M222 66q28 8 56 0" stroke="#c97a3a" strokeWidth="4" fill="none" opacity="0.7" />
          <path d="M198 62A52 11 0 0 0 302 62" fill="none" stroke="#f4d8a8" strokeWidth="3" transform="rotate(-14 250 62)" opacity="0.9" />
          <circle cx="54" cy="34" r="12" fill="#7fb8ff" /><path d="M48 25a12 12 0 0 1 14 18a10 10 0 0 0-14-18Z" fill="#cfe4ff" opacity="0.7" />
          <path d="M60 92L128 66" stroke="#fff" strokeWidth="2" strokeLinecap="round" opacity="0.85" /><circle cx="128" cy="66" r="2.6" fill="#fff" />
          <path d="M0 166C80 156 160 164 240 158S300 160 320 162V180H0Z" fill="#0b0a24" />
        </>
      );
    case 'koinobori':
      // Golden Week (Japan): carp streamers flying from a pole on Children's Day, a blue May sky
      return (
        <>
          <rect width="320" height="180" fill={g} />
          <ellipse cx="250" cy="40" rx="34" ry="10" fill="#fff" opacity="0.8" /><ellipse cx="276" cy="34" rx="20" ry="9" fill="#fff" opacity="0.8" />
          <rect x="40" y="10" width="4" height="150" rx="2" fill="#8a5a3a" />
          <circle cx="42" cy="10" r="5" fill="#ffd34d" />
          {([[26, '#2a4a8a', 1], [58, '#e0262a', 0.85], [88, '#ff8ab0', 0.72]] as const).map(([y, c, s], i) => (
            <g key={i} transform={`translate(44 ${y}) scale(${s})`}>
              <path d="M0 0h120q20 10 0 22l12 10H0Z" fill={c} transform="translate(0 -4)" />
              <path d="M24 -4q10 14 0 28M48 -4q10 14 0 28M72 -4q10 14 0 28M96 -4q10 14 0 28" stroke="#fff" strokeWidth="2" fill="none" opacity="0.45" />
              <circle cx="14" cy="9" r="6" fill="#fff" /><circle cx="14" cy="9" r="3" fill="#15121f" />
            </g>
          ))}
          <path d="M0 150C80 134 150 146 230 138S300 136 320 144V180H0Z" fill="#7cc46a" />
          <path d="M0 168C90 156 160 166 240 160S300 160 320 164V180H0Z" fill="#5aa84f" />
        </>
      );
    case 'school':
      return (
        <>
          <rect width="320" height="180" fill={g} />
          <rect x="8" y="8" width="304" height="164" rx="8" fill="none" stroke="#c99a5a" strokeWidth="6" />
          <g stroke="#f4f4ea" strokeWidth="3" strokeLinecap="round" fill="none" opacity="0.9">
            <path d="M30 40h12l-6 14zM48 40l6 14M54 40h8M70 44q6-6 10 0t10 0" />
            <path d="M200 30l10 18 10-18 10 18 10-18" />
            <path d="M40 120q10-16 20 0t20 0 20 0" />
            <path d="M230 120l8-14 8 14 8-14" />
          </g>
          <text x="104" y="86" fontFamily="'Jost', sans-serif" fontWeight="500" fontSize="34" fill="#f4f4ea" opacity="0.92">A B C</text>
          <text x="200" y="110" fontFamily="'Jost', sans-serif" fontWeight="500" fontSize="24" fill="#ffd34d" opacity="0.95">1 2 3</text>
          <rect x="226" y="138" width="70" height="8" rx="2" fill="#ffd34d" transform="rotate(-12 226 138)" /><path d="M296 128l8-2-2 10Z" fill="#f4c28a" transform="rotate(-12 226 138)" />
          <circle cx="60" cy="148" r="14" fill="#e0262a" /><path d="M60 134c-1-6 2-9 6-10" stroke="#2f8a3a" strokeWidth="3" fill="none" strokeLinecap="round" />
          <path d="M66 136c6-2 10 0 12 4-6 2-10 0-12-4Z" fill="#3aa84a" />
        </>
      );
  }
}

const GRADIENTS: Record<SeasonTheme, [string, string]> = {
  halloween: ['#2a0f4a', '#ff7a18'],
  harvest: ['#4a1d08', '#e0701a'],
  christmas: ['#0b1c4a', '#3a6fd0'],
  newyear: ['#070b26', '#3a2a7a'],
  valentine: ['#ff9ab5', '#e8265a'],
  heritage: ['#c8372d', '#1f8a4c'],
  awards: ['#0a0a10', '#3a2a08'],
  spring: ['#bfeaff', '#ffd1e6'],
  pride: ['#3a2a7a', '#e8a0d8'],
  summer: ['#5cc8ff', '#c8f0ff'],
  school: ['#1f5a46', '#2f7a5e'],
  patriotic: ['#1b2f6b', '#b22234'],
  lunar: ['#8a0f1c', '#e0262a'],
  lights: ['#0b1c4a', '#2a4fa8'],
  diya: ['#3a0a3f', '#c2245f'],
  seder: ['#2a2540', '#6b5a8e'],
  crescent: ['#0a1a3a', '#14587a'],
  sports: ['#0f3b2a', '#1d6b46'],
  winter: ['#9fd4f0', '#e8f6ff'],
  family: ['#ffb199', '#ff7aa2'],
  earth: ['#bfe9ff', '#7fd08a'],
  autumn: ['#5a2a12', '#f0a53a'],
  blossom: ['#ffe3ef', '#cdeaff'],
  ocean: ['#0a3a6a', '#2fa8c8'],
  blackfriday: ['#15121f', '#4a2a1a'],
  muertos: ['#1e0a2e', '#7a1f56'],
  shamrock: ['#bfe8ff', '#dff5d0'],
  galaxy: ['#05061a', '#1d1458'],
  koinobori: ['#6fc0ff', '#d6efff'],
};

/** the season's scene, sized by its container (slice: it always fills the tile) */
export function SeasonScene({ theme, className = '', onReady }: { theme: SeasonTheme; className?: string; onReady?: (svg: SVGSVGElement) => void }) {
  const [a, b] = GRADIENTS[theme];
  // a gradient id of its own per drawing: two tiles of one theme on a page (Cinco de Mayo + AAPI Heritage) shared `ss-heritage`, and a
  // url(#id) that resolves into a copy that is not rendered (display:none) paints nothing in Chromium and Firefox
  const id = `ss-${theme}-${useId().replace(/[^a-zA-Z0-9_-]/g, '')}`;
  return (
    <svg ref={onReady ? (el) => el && onReady(el) : undefined} className={`season-scene ${className}`} viewBox="0 0 320 180" preserveAspectRatio="xMidYMid slice" aria-hidden="true" focusable="false">
      <defs>
        <linearGradient id={id} x1="0" y1="0" x2="0" y2="1">
          <stop offset="0" stopColor={a} />
          <stop offset="1" stopColor={b} />
        </linearGradient>
      </defs>
      <Scene theme={theme} g={`url(#${id})`} />
    </svg>
  );
}
