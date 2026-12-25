import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';

const webRoot = path.resolve(import.meta.dirname, '..', '..');
const repoRoot = path.resolve(webRoot, '..', '..');

function parseDesignTokens(markdown) {
  const sectionStart = markdown.indexOf('## 2. Semantic tokens');
  const sectionEnd = markdown.indexOf('### Allowed foreground/background pairs', sectionStart);
  const block = markdown.slice(sectionStart, sectionEnd);
  const tokens = {};
  for (const line of block.split(/\r?\n/)) {
    const m = /^\|\s*([a-z0-9-]+)\s*\|\s*(#[0-9A-Fa-f]{6})\s*\|\s*(#[0-9A-Fa-f]{6})\s*\|$/.exec(
      line.trim(),
    );
    if (m) {
      tokens[m[1]] = {
        dark: m[2].toLowerCase(),
        light: m[3].toLowerCase(),
      };
    }
  }
  return tokens;
}

function extractCssBlock(css, selectorPattern) {
  const m = selectorPattern.exec(css);
  if (!m) return '';
  return m[1];
}

function parseCustomProperties(block) {
  const props = {};
  for (const m of block.matchAll(/--([a-z0-9-]+)\s*:\s*([^;]+);/gi)) {
    props[m[1]] = m[2].trim().toLowerCase();
  }
  return props;
}

function srgbToLinear(hexChannel) {
  const c = hexChannel / 255;
  return c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
}

function luminance(hex) {
  const r = parseInt(hex.slice(1, 3), 16);
  const g = parseInt(hex.slice(3, 5), 16);
  const b = parseInt(hex.slice(5, 7), 16);
  return 0.2126 * srgbToLinear(r) + 0.7152 * srgbToLinear(g) + 0.0722 * srgbToLinear(b);
}

function contrastRatio(fgHex, bgHex) {
  const l1 = luminance(fgHex);
  const l2 = luminance(bgHex);
  const light = Math.max(l1, l2);
  const dark = Math.min(l1, l2);
  return (light + 0.05) / (dark + 0.05);
}

const CONTRAST_SPECS = [
  ['foreground', ['background', 'surface', 'surface-elevated'], 4.5],
  ['muted-foreground', ['background', 'surface', 'surface-elevated'], 4.5],
  ['primary', ['background', 'surface', 'surface-elevated'], 4.5],
  ['primary-foreground', ['primary'], 4.5],
  ['signature-foreground', ['signature'], 4.5],
  ['secondary-foreground', ['secondary-background'], 4.5],
  ['disabled-foreground', ['disabled-background'], 4.5],
  ['destructive-foreground', ['destructive'], 4.5],
  ['seat-selected-foreground', ['seat-selected'], 4.5],
  ['cinematic-foreground', ['cinematic-background'], 4.5],
  ['cinematic-action-foreground', ['cinematic-action'], 4.5],
  ['ticket-foreground', ['ticket-background'], 4.5],
  ['ticket-footer-foreground', ['ticket-footer-background'], 4.5],
  ['qr-foreground', ['qr-background'], 4.5],
  ['foreground', ['surface-hover', 'surface-active'], 4.5],
  ['success-foreground', ['surface', 'surface-elevated'], 4.5],
  ['warning-foreground', ['surface', 'surface-elevated'], 4.5],
  ['info-foreground', ['surface', 'surface-elevated'], 4.5],
  ['destructive', ['surface', 'surface-elevated'], 4.5],
  ['seat-available', ['surface', 'surface-elevated'], 4.5],
  ['seat-current-hold', ['surface', 'surface-elevated'], 4.5],
  ['seat-held', ['surface', 'surface-elevated'], 4.5],
  ['seat-booked', ['surface', 'surface-elevated'], 4.5],
  ['seat-blocked', ['surface', 'surface-elevated'], 4.5],
  ['border-interactive', ['background', 'surface', 'surface-elevated'], 3.0],
  ['focus', ['background', 'surface', 'surface-elevated'], 3.0],
  ['cinematic-action', ['cinematic-background', 'signature', 'ticket-background'], 3.0],
];

describe('Canonical semantic token foundation & 98 contrast matrix (B10.B)', () => {
  const designMd = fs.readFileSync(path.join(repoRoot, 'DESIGN.md'), 'utf8');
  const tokensCss = fs.readFileSync(path.join(webRoot, 'src', 'styles', 'tokens.css'), 'utf8');
  const indexCss = fs.readFileSync(path.join(webRoot, 'src', 'styles', 'index.css'), 'utf8');

  const designTokens = parseDesignTokens(designMd);
  const tokenNames = Object.keys(designTokens);
  const lightProps = parseCustomProperties(
    extractCssBlock(tokensCss, /:root,\s*\[data-theme='light'\]\s*\{([\s\S]*?)\}/),
  );
  const darkProps = parseCustomProperties(
    extractCssBlock(tokensCss, /\[data-theme='dark'\]\s*\{([\s\S]*?)\}/),
  );
  const themeProps = parseCustomProperties(
    extractCssBlock(indexCss, /@theme inline\s*\{([\s\S]*?)\}/),
  );

  it('declares all 40 DESIGN.md semantic tokens identically in Light, Dark, and Tailwind 4 @theme inline', () => {
    expect(tokenNames).toHaveLength(40);
    for (const name of tokenNames) {
      expect(lightProps[name], `light --${name}`).toBe(designTokens[name].light);
      expect(darkProps[name], `dark --${name}`).toBe(designTokens[name].dark);
      expect(themeProps[`color-${name}`], `@theme --color-${name}`).toBe(`var(--${name})`);
    }
    expect(lightProps['seat-current-hold']).toBe('#514385');
    expect(darkProps['seat-current-hold']).toBe('#e1beff');
    expect(lightProps['seat-selected-foreground']).toBe('#ffffff');
    expect(darkProps['seat-selected-foreground']).toBe('#171207');
    expect(lightProps.muted).toBe('var(--muted-foreground)');
    expect(darkProps.muted).toBe('var(--muted-foreground)');
    expect(themeProps['color-muted']).toBe('var(--muted)');
    for (const alias of ['available', 'selected', 'held', 'booked', 'blocked']) {
      expect(lightProps[alias]).toBe(`var(--seat-${alias})`);
      expect(darkProps[alias]).toBe(`var(--seat-${alias})`);
    }
  });

  it('passes all 98 explicit flat-color contrast combinations (unrounded WCAG precision)', () => {
    let checked = 0;
    const failures = [];
    for (const theme of ['dark', 'light']) {
      const palette = theme === 'dark' ? darkProps : lightProps;
      for (const [fg, bgs, minRatio] of CONTRAST_SPECS) {
        for (const bg of bgs) {
          checked += 1;
          const ratio = contrastRatio(palette[fg], palette[bg]);
          if (ratio < minRatio) {
            failures.push(`${theme} ${fg}/${bg}: ${ratio.toFixed(4)} < ${minRatio}`);
          }
        }
      }
    }
    expect(checked).toBe(98);
    expect(failures).toEqual([]);
  });
});
