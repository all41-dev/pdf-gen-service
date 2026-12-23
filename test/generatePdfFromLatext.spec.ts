import { expect, use } from 'chai';
import chaiAsPromised from 'chai-as-promised';
import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { generatePdfFromLatex } from '../src/pdfGeneration/generatePdfFromLatex';
import { describe, it } from 'mocha';
import type { Image } from '../src/pdfGeneration/generatePdfFromLatex';
import { execFile } from 'node:child_process';

// These tests really compile LaTeX: they are skipped when xelatex isn't installed
function xelatexAvailable(): Promise<boolean> {
  return new Promise((resolve) => {
    execFile('xelatex', ['--version'], (error) => resolve(!error));
  });
}
const requireXelatex = async function (this: Mocha.Context) {
  if (!(await xelatexAvailable())) {
    this.skip();
  }
};

use(chaiAsPromised);
const templates = path.join(__dirname, 'latexTemplates');

describe('error handling', function () {
  this.timeout(20_000);
  before(requireXelatex);
  const latexTemplate = String.raw`\documentclass{article}
\begin{document}
\invalidcommand
\end{document}`;
  it('rejects LaTeX with an undefined command', async () => {
    await expect(generatePdfFromLatex(latexTemplate)).to.be.rejectedWith(
      /Undefined control sequence/,
    );
  });
});

describe('generatePdfFromLatex with valid input', function () {
  this.timeout(20_000);
  before(requireXelatex);

  const cases: Array<{
    name: string;
    file: string;
    images: Image[];
  }> = [
    { name: 'simple invoice', file: 'test1.tex', images: [] },
    {
      name: 'latex with images',
      file: 'test2.tex',

      images: [
        {
          name: 'logo.png',
          source: {
            url: 'https://placehold.co/600x200/png?text=Test+Logo',
          },
        },
      ],
    },
  ];
  for (const { name, file, images } of cases) {
    it(`generates a PDF for ${name}`, async () => {
      const latex = await readFile(path.join(templates, file), 'utf-8');
      const pdf = await generatePdfFromLatex(latex, images);

      expect(pdf.subarray(0, 5).toString()).to.equal('%PDF-');
    });
  }
});
