import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

const page = readFileSync(join(import.meta.dirname, '..', 'dist', 'herencias-inmobiliarias', 'index.html'), 'utf8');
const main = page.match(/<main[\s\S]*<\/main>/)?.[0] ?? '';
const text = main.replace(/<[^>]+>/g, ' ').replace(/&amp;|&#38;/g, '&').replace(/\s+/g, ' ');

test('herencias keeps its copy, service data and guide download', () => {
  for (const sentence of [
    'Cuando una herencia es mucho más que una herencia.',
    'De la documentación a la decisión estratégica.',
    'Documentación', 'Herederos', 'Inventario patrimonial', 'Valoración', 'Aceptación y adjudicación',
    'Fiscalidad', 'Alternativas', 'Acuerdo familiar', 'Ejecución',
    'Valor fiscal', 'Valor sentimental', 'Valor de mercado',
    'Conservar', 'Alquilar', 'Vender', 'Decisiones precipitadas', 'Problemas sin resolver',
    'Se centra en la operación', 'Piensa en proteger el patrimonio', 'Nuestro mandato',
    '¿Ha heredado una vivienda y necesita decidir con más contexto?',
  ]) {
    assert.ok(text.includes(sentence), `Missing copy: ${sentence}`);
  }
  assert.match(main, /id="proceso"/);
  assert.match(main, /downloads\/guia-herencias-inmobiliarias\.pdf/);
  assert.match(page, /Representación inmobiliaria en herencias/);
});

test('herencias follows the Firma system on its first screen', () => {
  assert.equal(main.includes('class="eyebrow"'), false, 'No eyebrows');
  assert.match(main, /<a[^>]*data-hero-primary-cta[^>]*>\s*Solicitar una consulta/);
  assert.match(main, /class="ap-breadcrumb"/);
  assert.match(main, /class="heritage-hero__monogram"/);
  assert.match(main, /decidir\.<\/span>/);
});

test('herencias numbers its nine process steps across the three phases', () => {
  assert.deepEqual([...main.matchAll(/<ol[^>]*class="heritage-steps"[^>]*start="(\d)"/g)].map((m) => m[1]), ['1', '4', '7']);
});

test('herencias states the limits of the guide next to its download', () => {
  const guide = main.match(/heritage-guide__copy[\s\S]*?<\/section>/)?.[0] ?? '';
  assert.match(guide, /Esta guía orienta la decisión inmobiliaria y la coordinación familiar; no sustituye asesoramiento jurídico ni fiscal especializado\./);
});

const news = readFileSync(join(import.meta.dirname, '..', 'dist', 'actualidad', 'index.html'), 'utf8');
const newsMain = news.match(/<main[\s\S]*<\/main>/)?.[0] ?? '';

test('actualidad follows the Firma system without touching the archive', () => {
  assert.equal(newsMain.includes('class="eyebrow"'), false, 'No eyebrows');
  assert.equal(newsMain.includes('italic-gold'), false, 'Roman accent only');
  assert.match(newsMain, /class="ap-breadcrumb"/);
  assert.match(newsMain, /<a[^>]*data-hero-primary-cta[^>]*>\s*Buscar en el archivo/);
  for (const hook of ['id="archivo"', 'data-media-toolbar', 'data-media-search', 'data-media-chip', 'data-media-grid', 'data-media-empty']) {
    assert.ok(newsMain.includes(hook), `Missing archive hook: ${hook}`);
  }
});
