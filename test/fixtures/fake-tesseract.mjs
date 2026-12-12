#!/usr/bin/env node
// A stand-in for tesseract, for tests: prints the words of a made-up 96 x 48 screen as TSV.
// With FAKE_TESS_MANY set, it prints 200 words.
const head = 'level\tpage_num\tblock_num\tpar_num\tline_num\tword_num\tleft\ttop\twidth\theight\tconf\ttext';
const word = (block, line, n, left, top, width, height, conf, text) => ['5', '1', block, '1', line, n, left, top, width, height, conf, text].join('\t');
let rows = [
  '1\t1\t0\t0\t0\t0\t0\t0\t96\t48\t-1\t',
  word(1, 1, 1, 10, 10, 20, 8, 96, 'Sign'),
  word(1, 1, 2, 34, 10, 10, 8, 95.5, 'in'),
  word(2, 1, 1, 60, 30, 20, 8, 91, 'Cancel'),
  word(3, 1, 1, 10, 40, 20, 8, 90, 'Cancel'),
  word(4, 1, 1, 70, 5, 10, 8, 20, 'junk'),
  word(5, 1, 1, 80, 40, 4, 4, 88, ' '),
];
if (process.env.FAKE_TESS_MANY) rows = Array.from({ length: 200 }, (_, i) => word(1, i + 1, 1, 1, i, 5, 1, 90, `w${i}`));
process.stdout.write(`${[head, ...rows].join('\n')}\n`);
