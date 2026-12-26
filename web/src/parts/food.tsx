import type { ReactNode } from 'react';

/**
 * Small drawings of the dishes, seen from above. There are no photos in the dataset, and stock photos would show food
 * that these kitchens do not make. Built from a few shapes, so every variant of a dish looks the same everywhere.
 */
const herb = '#4f9a3c';
const golden = '#dd9a3a';
const crust = '#b8702a';

type Spot = [x: number, y: number, turn?: number];
const dots = (at: Spot[], r: number, fill: string) =>
  at.map(([x, y], i) => <circle key={`${fill}${i}`} cx={x} cy={y} r={r} fill={fill} />);
const leaves = (at: Spot[]) =>
  at.map(([x, y, turn = 0], i) => (
    <ellipse key={i} cx={x} cy={y} rx="3" ry="1.500" fill={herb} transform={`rotate(${turn} ${x} ${y})`} />
  ));
const chunks = (at: Spot[], w: number, h: number, fill: string, edge: string, round = 2) =>
  at.map(([x, y, turn = 0], i) => (
    <rect
      key={i}
      x={x - w / 2}
      y={y - h / 2}
      width={w}
      height={h}
      rx={round}
      fill={fill}
      stroke={edge}
      transform={`rotate(${turn} ${x} ${y})`}
    />
  ));
const grains = (at: Spot[], fill: string) =>
  at.map(([x, y, turn = 0], i) => (
    <ellipse key={i} cx={x} cy={y} rx="2.600" ry="0.900" fill={fill} transform={`rotate(${turn} ${x} ${y})`} />
  ));

const around: Spot[] = [
  [24, 25, 20],
  [38, 23, -25],
  [42, 36, 40],
  [31, 41, -10],
  [21, 37, 65],
];
const rice: Spot[] = [
  [20, 27, 20],
  [27, 20, 70],
  [34, 25, -30],
  [42, 24, 40],
  [24, 34, -50],
  [31, 32, 10],
  [39, 33, 80],
  [45, 31, -20],
  [22, 41, 30],
  [30, 44, -70],
  [37, 41, 20],
  [43, 40, -40],
  [27, 38, 0],
  [35, 18, 10],
];

const Leaf = () => (
  <>
    <path d="M8 40C6 22 24 9 57 12c3 24-9 42-33 43C15 55 9 50 8 40Z" fill="#5da24a" />
    <path d="M10 50C22 40 38 26 57 12" fill="none" stroke="#3f7d31" strokeWidth="1.500" />
  </>
);
const Plate = ({ children }: { children: ReactNode }) => (
  <>
    <circle cx="32" cy="32" r="27" fill="#e4e1d8" />
    <circle cx="32" cy="32" r="22.500" fill="#f8f6f0" />
    {children}
  </>
);
const Bowl = ({ rim = '#b87546', fill, children }: { rim?: string; fill: string; children?: ReactNode }) => (
  <>
    <circle cx="32" cy="32" r="27" fill={rim} />
    <circle cx="32" cy="32" r="23.500" fill="rgb(0 0 0 / 0.18)" />
    <circle cx="32" cy="33" r="22" fill={fill} />
    {children}
  </>
);
const Dip = ({ x, y, r = 7, fill }: { x: number; y: number; r?: number; fill: string }) => (
  <>
    <circle cx={x} cy={y} r={r} fill="#d9d5cb" />
    <circle cx={x} cy={y} r={r - 1.8} fill={fill} />
  </>
);

const steel = '#c9ced0';
const white = '#f3f1ea';
const curry = (fill: string, pieces: ReactNode, garnish: Spot[] = around.slice(0, 3)) => (
  <Bowl fill={fill}>
    <path
      d="M17 27c5-8 14-11 22-9"
      fill="none"
      stroke="rgb(255 255 255 / 0.35)"
      strokeWidth="2"
      strokeLinecap="round"
    />
    {pieces}
    {leaves(garnish.map(([x, y, t]) => [x + 5, y + 3, t] as Spot))}
  </Bowl>
);
const paneer = chunks(around, 9, 7.5, '#fff6e2', '#e5cfa2');
const meat = chunks(around, 11, 8, '#a4572a', '#7c3d1a', 4);
const riceBowl = (fill: string, grain: string, toppings: ReactNode) => (
  <Bowl rim={steel} fill={fill}>
    {grains(rice, grain)}
    {toppings}
    {leaves([
      [28, 28, 40],
      [40, 44, -30],
      [19, 32, 80],
    ])}
  </Bowl>
);
const biryani = (toppings: ReactNode) => riceBowl('#f0b648', '#fbe3a4', toppings);
const bun = (filling: ReactNode) => (
  <Plate>
    <path d="M15 31c0-10 8-15 17-15s17 5 17 15Z" fill={golden} />
    <path d="M20 26c2-4 7-6 12-6" fill="none" stroke="#f3c374" strokeWidth="2" strokeLinecap="round" />
    {filling}
    <path d="M15 38h34c0 6-3 9-8 9H23c-5 0-8-3-8-9Z" fill="#cf8a30" />
  </Plate>
);

const dish = (match: RegExp, drawing: ReactNode) => ({ match, drawing });
const art = [
  dish(
    /dosa/,
    <>
      <Leaf />
      <rect x="10" y="26" width="42" height="14" rx="7" fill={golden} transform="rotate(-24 31 33)" />
      <path d="M17 41 47 28M19 36l24-11" stroke={crust} strokeWidth="1.300" strokeLinecap="round" opacity="0.6" />
      <Dip x={45} y={44} fill="#f6f4ea" />
      <Dip x={22} y={21} r={6} fill="#d8542a" />
    </>,
  ),
  dish(
    /idli/,
    <>
      <Leaf />
      {dots(
        [
          [24, 27],
          [37, 22],
          [36, 36],
        ],
        7.5,
        '#d8d5ca',
      )}
      {dots(
        [
          [24, 26],
          [37, 21],
          [36, 35],
        ],
        7.5,
        '#fffdf6',
      )}
      <Dip x={21} y={43} r={8} fill="#cf7426" />
    </>,
  ),
  dish(
    /medu vada/,
    <>
      <Leaf />
      {(
        [
          [24, 26],
          [39, 22],
          [36, 38],
        ] as Spot[]
      ).map(([x, y]) => (
        <circle key={x} cx={x} cy={y} r="5.700" fill="none" stroke={crust} strokeWidth="5.200" />
      ))}
      <Dip x={20} y={43} r={7.5} fill="#f6f4ea" />
    </>,
  ),
  dish(/upma/, riceBowl('#f3dfae', '#fff6dc', dots(around, 2.2, '#d9692b'))),
  dish(/lemon rice/, riceBowl('#f6d54a', '#fdf0a8', dots(around, 2.2, '#a9632a'))),
  dish(
    /jeera rice/,
    riceBowl(
      '#f1ecdf',
      '#ffffff',
      grains(
        [
          [26, 26, 30],
          [38, 30, -20],
          [30, 40, 60],
          [41, 38, 10],
          [22, 34, 0],
        ],
        '#7a4b22',
      ),
    ),
  ),
  dish(/khichdi/, riceBowl('#e9c355', '#f7e19a', dots(around, 2.4, '#e07b2c'))),
  dish(/egg fried rice/, riceBowl('#f2cf86', '#fff1cf', chunks(around, 8, 5, '#ffd84a', '#e3ae22', 2.5))),
  dish(/fried rice/, riceBowl('#dd6b33', '#f4a56d', chunks(around, 6, 4, '#7fb04a', '#5b8a30', 1.5))),
  dish(
    /egg biryani/,
    biryani(
      around.slice(0, 4).map(([x, y]) => (
        <g key={x}>
          <ellipse cx={x} cy={y} rx="6" ry="4.800" fill="#fffdf4" />
          <circle cx={x} cy={y} r="2.700" fill="#f3a81c" />
        </g>
      )),
    ),
  ),
  dish(/paneer biryani/, biryani(paneer)),
  dish(
    /veg dum biryani/,
    biryani([
      dots(around.slice(0, 3), 3, '#e2702b'),
      dots(
        [
          [34, 34],
          [20, 30],
          [40, 43],
        ],
        2.6,
        '#62a03f',
      ),
    ]),
  ),
  dish(/biryani/, biryani(meat)),
  dish(
    /noodles/,
    <Bowl rim="#33414a" fill="#e9b355">
      {[20, 25, 30, 35, 40, 45].map((y, i) => (
        <path
          key={y}
          d={`M${i % 2 ? 15 : 17} ${y}q5-5 10 0t10 0 10 0`}
          fill="none"
          stroke={i % 2 ? '#f8d58c' : '#c98d30'}
          strokeWidth="2.200"
          strokeLinecap="round"
        />
      ))}
      {chunks(
        [
          [25, 27, 30],
          [39, 36, -40],
          [29, 41, 10],
        ],
        8,
        2.6,
        '#e05a33',
        'none',
        1.3,
      )}
      {chunks(
        [
          [37, 24, -20],
          [22, 36, 60],
        ],
        8,
        2.6,
        '#5da24a',
        'none',
        1.3,
      )}
    </Bowl>,
  ),
  dish(/manchurian/, curry('#7c3519', dots(around, 6, '#a5562a'))),
  dish(
    /chilli paneer/,
    curry('#a93a20', [
      paneer,
      chunks(
        [
          [32, 32, 45],
          [40, 29, 10],
        ],
        8,
        3,
        '#5da24a',
        'none',
        1.5,
      ),
    ]),
  ),
  dish(
    /kung pao/,
    curry('#8f3b1d', [
      meat,
      dots(
        [
          [32, 32],
          [27, 42],
          [41, 28],
        ],
        2.4,
        '#e9c48a',
      ),
    ]),
  ),
  dish(/chettinad/, curry('#74351a', meat)),
  dish(/rogan josh/, curry('#a8321d', meat)),
  dish(
    /butter chicken/,
    curry('#ea7a35', [
      meat,
      <path key="c" d="M22 31c5-6 14 6 21-1" fill="none" stroke="#fdeeda" strokeWidth="2" strokeLinecap="round" />,
    ]),
  ),
  dish(
    /paneer butter masala/,
    curry('#ee7b33', [
      paneer,
      <path key="c" d="M22 32c5-6 14 6 21-1" fill="none" stroke="#fff2df" strokeWidth="2" strokeLinecap="round" />,
    ]),
  ),
  dish(
    /kadai paneer/,
    curry('#c4491f', [
      paneer,
      chunks(
        [
          [32, 32, 45],
          [40, 30, 10],
        ],
        9,
        3.2,
        '#5da24a',
        'none',
        1.5,
      ),
    ]),
  ),
  dish(
    /dal makhani/,
    curry('#6d3420', [
      dots(
        [
          [23, 26],
          [30, 40],
          [40, 38],
          [37, 25],
          [28, 31],
          [43, 31],
          [22, 36],
        ],
        2.3,
        '#8f4c30',
      ),
      <path key="c" d="M23 33c5-6 13 6 19-1" fill="none" stroke="#fdeeda" strokeWidth="2.200" strokeLinecap="round" />,
    ]),
  ),
  dish(
    /chole/,
    <Plate>
      <ellipse cx="38" cy="25" rx="15" ry="12.500" fill={golden} />
      <path d="M27 20c5-6 15-6 20 0" fill="none" stroke="#f3c374" strokeWidth="2.500" strokeLinecap="round" />
      <circle cx="24" cy="39" r="12.500" fill="#b87546" />
      <circle cx="24" cy="39" r="10" fill="#8a4a20" />
      {dots(
        [
          [20, 36],
          [27, 35],
          [24, 41],
          [19, 42],
          [29, 42],
        ],
        2.5,
        '#d9a45a',
      )}
      {leaves([[24, 38, 30]])}
    </Plate>,
  ),
  dish(
    /paratha/,
    <Plate>
      <circle cx="30" cy="30" r="17" fill="#e6b469" />
      {dots(
        [
          [24, 24],
          [35, 22],
          [38, 33],
          [27, 37],
          [21, 32],
          [31, 29],
        ],
        2.3,
        crust,
      )}
      <rect x="27" y="26" width="7" height="6" rx="1.500" fill="#fff3b8" transform="rotate(12 30 29)" />
      <Dip x={45} y={44} fill="#fbfaf4" />
    </Plate>,
  ),
  dish(
    /pav bhaji/,
    <Plate>
      <circle cx="25" cy="36" r="14" fill="#b87546" />
      <circle cx="25" cy="36" r="11.500" fill="#d9522a" />
      <rect x="22" y="32" width="6" height="5" rx="1.500" fill="#fff0a8" />
      {leaves([
        [20, 40, 20],
        [30, 41, -30],
      ])}
      {chunks(
        [
          [42, 21, -10],
          [47, 33, 10],
        ],
        12,
        11,
        golden,
        crust,
        4,
      )}
    </Plate>,
  ),
  dish(/vada pav/, bun(<ellipse cx="32" cy="34.500" rx="14" ry="5" fill="#e0b23a" />)),
  dish(
    /dabeli/,
    bun(
      <>
        <path d="M16 31h32v7H16Z" fill="#8a4a2c" />
        {dots(
          [
            [20, 34],
            [27, 36],
            [34, 33],
            [41, 36],
            [45, 33],
          ],
          1.7,
          '#c8283c',
        )}
        {dots(
          [
            [23, 33],
            [30, 34],
            [38, 35],
          ],
          1.3,
          '#f2d38a',
        )}
      </>,
    ),
  ),
  dish(
    /pani puri/,
    <Plate>
      <Dip x={32} y={32} r={8.5} fill="#7a9b3a" />
      {(
        [
          [32, 16],
          [47, 26],
          [42, 44],
          [22, 44],
          [17, 26],
        ] as Spot[]
      ).map(([x, y]) => (
        <g key={x}>
          <circle cx={x} cy={y} r="6.500" fill={golden} />
          <circle cx={x} cy={y} r="2.700" fill="#8a5320" />
          <circle cx={x - 2.6} cy={y - 3} r="1.300" fill="#f6d08c" />
        </g>
      ))}
    </Plate>,
  ),
  dish(
    /bhel puri/,
    riceBowl('#e8c27a', '#fff3d4', [
      dots(around, 2.5, '#d8472f'),
      dots(
        [
          [31, 32],
          [26, 40],
          [43, 30],
        ],
        2,
        '#6da34a',
      ),
      grains(
        [
          [25, 30, 60],
          [36, 37, -20],
          [33, 22, 20],
        ],
        '#c98d30',
      ),
    ]),
  ),
  dish(
    /sprouts/,
    <Bowl rim={steel} fill="#a9bf68">
      {around
        .concat([
          [31, 31],
          [37, 43],
          [26, 20],
        ])
        .map(([x, y], i) => (
          <path
            key={i}
            d={`M${x - 3} ${y}c0-4 5-4 5 0 0 3 3 3 3 6`}
            fill="none"
            stroke={i % 2 ? '#f2eccb' : '#dfe6a8'}
            strokeWidth="2.200"
            strokeLinecap="round"
          />
        ))}
      {dots(
        [
          [30, 26],
          [40, 31],
          [25, 42],
        ],
        2.6,
        '#d8472f',
      )}
    </Bowl>,
  ),
  dish(
    /kathi roll/,
    <Plate>
      <g transform="rotate(-38 32 32)">
        <rect x="11" y="25" width="42" height="14" rx="7" fill="#e6b469" />
        <path d="M12 32h18" stroke={crust} strokeWidth="1.500" strokeDasharray="3 4" strokeLinecap="round" />
        <path d="M33 24h15c4 0 6 3 6 8s-2 8-6 8H33Z" fill="#dfe6e2" />
        <path d="M38 24v16M44 24v16" stroke="#b9c7bf" strokeWidth="1.200" />
        <ellipse cx="12.500" cy="32" rx="3" ry="6" fill="#a4572a" />
        <circle cx="12.500" cy="30" r="1.500" fill={herb} />
      </g>
    </Plate>,
  ),
  dish(
    /(paneer tikka|quinoa) salad|grilled chicken bowl/,
    <Bowl rim={steel} fill="#8dbb5a">
      <path d="M14 34c4-10 10-2 12-10 6 4 10-4 14 2 6-2 9 6 9 10-2 10-9 15-17 15s-16-6-18-17Z" fill="#6fa544" />
      {dots(
        [
          [24, 40],
          [41, 30],
          [33, 23],
        ],
        3.4,
        '#d8472f',
      )}
      {chunks(
        [
          [31, 34, 20],
          [22, 29, -30],
          [40, 41, 40],
        ],
        8,
        7,
        '#f0c27a',
        crust,
      )}
    </Bowl>,
  ),
  dish(
    /thali/,
    <>
      <circle cx="32" cy="32" r="28" fill="#aeb6b9" />
      <circle cx="32" cy="32" r="25" fill="#dfe3e4" />
      <circle cx="32" cy="35" r="9.500" fill="#fdfbf3" />
      <Dip x={17} y={25} fill="#d9692b" />
      <Dip x={32} y={16} fill="#e9b737" />
      <Dip x={47} y={25} fill="#6fa544" />
      <path d="M41 42a9 9 0 0 1-15 9Z" fill={golden} />
    </>,
  ),
  dish(
    /fish/,
    <Plate>
      <path d="M12 33c7-12 24-14 34-3l8-7v20l-8-7C36 46 19 45 12 33Z" fill="#cf7f30" />
      <path d="M22 26l4 14M29 24l4 17M36 25l3 14" stroke="#9a5418" strokeWidth="1.600" strokeLinecap="round" />
      <circle cx="18" cy="32" r="1.600" fill="#3a2410" />
      <path d="M36 47a7 7 0 0 1 13-5Z" fill="#f4e04d" stroke="#d6bf23" />
      {leaves([
        [20, 45, 20],
        [25, 48, -30],
      ])}
    </Plate>,
  ),
  dish(
    /prawn/,
    curry(
      '#e2662c',
      around.map(([x, y, turn = 0], i) => (
        <path
          key={i}
          d={`M${x - 5} ${y + 2}c0-8 10-8 10-1 0 3-3 4-5 3`}
          fill="none"
          stroke="#ffb48a"
          strokeWidth="3.600"
          strokeLinecap="round"
          transform={`rotate(${turn} ${x} ${y})`}
        />
      )),
    ),
  ),
  dish(
    /crab/,
    curry(
      '#b8431f',
      <>
        <ellipse cx="32" cy="34" rx="10" ry="7.500" fill="#ee6a3a" />
        <path
          d="M22 32c-5-2-6-7-3-10M42 32c5-2 6-7 3-10M23 38l-6 4M41 38l6 4M26 41l-3 6M38 41l3 6"
          fill="none"
          stroke="#ee6a3a"
          strokeWidth="2.800"
          strokeLinecap="round"
        />
        <circle cx="29" cy="30" r="1.300" fill="#3a1408" />
        <circle cx="35" cy="30" r="1.300" fill="#3a1408" />
      </>,
      [],
    ),
  ),
  dish(
    /gulab/,
    <Bowl rim={steel} fill="#d98f3b">
      {around.slice(0, 4).map(([x, y]) => (
        <g key={x}>
          <circle cx={x} cy={y} r="7" fill="#6e2f14" />
          <path
            d={`M${x - 4} ${y - 2}c1-3 4-4 6-3`}
            fill="none"
            stroke="#c98a5e"
            strokeWidth="1.700"
            strokeLinecap="round"
          />
        </g>
      ))}
    </Bowl>,
  ),
  dish(
    /rasmalai/,
    <Bowl rim={steel} fill="#fbeec2">
      {dots(around.slice(0, 4), 7.2, '#f0d98e')}
      {dots(
        around.slice(0, 4).map(([x, y]) => [x - 0.6, y - 0.8]),
        6.2,
        '#fff8df',
      )}
      {grains(
        [
          [31, 32, 20],
          [22, 24, 60],
          [40, 37, -30],
          [35, 21, 10],
        ],
        '#7da24a',
      )}
    </Bowl>,
  ),
  dish(
    /custard/,
    <Bowl rim={steel} fill="#fbdc6e">
      {chunks(
        [
          [24, 26, 20],
          [40, 38, -15],
        ],
        7,
        7,
        '#d8404a',
        'none',
        3,
      )}
      {chunks(
        [
          [38, 24, 40],
          [22, 39, 0],
        ],
        7,
        6,
        '#7bb545',
        'none',
        2,
      )}
      {dots(
        [
          [32, 33],
          [31, 44],
          [44, 30],
        ],
        3.6,
        '#7a2f63',
      )}
    </Bowl>,
  ),
  dish(
    /chikki/,
    <Plate>
      {chunks(
        [
          [25, 25, -18],
          [39, 29, 14],
          [28, 41, 6],
        ],
        17,
        11,
        '#c9822c',
        '#99591a',
        2,
      )}
      {dots(
        [
          [21, 24],
          [28, 26],
          [25, 28],
          [36, 27],
          [43, 30],
          [38, 32],
          [24, 40],
          [31, 42],
          [28, 38],
        ],
        1.9,
        '#f3dcae',
      )}
    </Plate>,
  ),
  dish(
    /brownie/,
    <Plate>
      {chunks([[32, 32, -12]], 26, 22, '#4d2616', '#331509', 3)}
      <path d="M20 30c4-8 7 8 11 0s7 8 13-1" fill="none" stroke="#f5e6d5" strokeWidth="2" strokeLinecap="round" />
      {dots(
        [
          [25, 39],
          [38, 38],
          [40, 25],
        ],
        1.8,
        '#c98d58',
      )}
    </Plate>,
  ),
];
const cloche = (
  <Plate>
    <path d="M17 38a15 15 0 0 1 30 0Z" fill={white} stroke="#c9c4b6" />
    <path d="M14 39h36" stroke="#a9a392" strokeWidth="2.500" strokeLinecap="round" />
    <circle cx="32" cy="21.500" r="2" fill="#a9a392" />
  </Plate>
);

/** Decoration: the dish name always stands next to it, so screen readers skip it. */
export function Food({ name, size = 44 }: { name: string; size?: number }) {
  const lower = name.toLowerCase();
  const drawing = art.find(({ match }) => match.test(lower))?.drawing ?? cloche;
  return (
    <svg className="food" viewBox="0 0 64 64" width={size} height={size} aria-hidden="true">
      {drawing}
    </svg>
  );
}
