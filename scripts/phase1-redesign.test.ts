import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';

const DIST = join(import.meta.dirname, '..', 'dist');

const readDist = (relPath: string): string => {
  const full = join(DIST, relPath);
  assert.equal(existsSync(full), true, `Missing build artifact: ${relPath}`);
  return readFileSync(full, 'utf8');
};

const extractGraphIds = (html: string): string[] => {
  const matches = [...html.matchAll(/<script[^>]*type="application\/ld\+json"[^>]*>([\s\S]*?)<\/script>/g)];
  assert.ok(matches.length >= 1, 'Expected at least one JSON-LD script block');
  const ids: string[] = [];
  for (const match of matches) {
    const parsed = JSON.parse(match[1]);
    const nodes = Array.isArray(parsed?.['@graph']) ? parsed['@graph'] : [parsed];
    for (const node of nodes) {
      if (typeof node?.['@id'] === 'string') ids.push(node['@id']);
    }
  }
  return ids;
};

const extractDesktopNav = (html: string): string => {
  const match = html.match(/<nav class="nav" aria-label="Principal">([\s\S]*?)<\/nav>/);
  assert.ok(match, 'Expected desktop nav[aria-label="Principal"]');
  return match[1];
};

test('JSON-LD @graph has zero duplicate @id on Home, Partners, and all partner dossiers', () => {
  const pages = [
    'index.html',
    'partners/index.html',
    'partners/augusto-zeolite/index.html',
    'partners/lora-galeva/index.html',
    'partners/santiago-martinez/index.html',
  ];
  for (const page of pages) {
    const ids = extractGraphIds(readDist(page));
    const seen = new Set<string>();
    const dupes: string[] = [];
    for (const id of ids) {
      if (seen.has(id)) dupes.push(id);
      seen.add(id);
    }
    assert.deepEqual(dupes, [], `Duplicate JSON-LD @id found in ${page}: ${dupes.join(', ')}`);
  }
});

test('desktop nav marks aria-current="page" on active sections and omits Herencias', () => {
  const cases = [
    { page: 'partners/index.html', hrefNeedle: 'partners/" aria-current="page"' },
    { page: 'actualidad/index.html', hrefNeedle: 'actualidad/" aria-current="page"' },
    { page: 'zonas/index.html', hrefNeedle: 'zonas/" aria-current="page"' },
  ];
  for (const { page, hrefNeedle } of cases) {
    const nav = extractDesktopNav(readDist(page));
    assert.ok(nav.includes(hrefNeedle), `Expected ${hrefNeedle} inside desktop nav on ${page}`);
    assert.equal(nav.includes('herencias-inmobiliarias/'), false, `Desktop nav on ${page} must omit Herencias`);
  }
});

test('Santiago dossier shows the direct contact published for him', () => {
  const { contact } = JSON.parse(source('src/data/partners/santiago-martinez.json'));
  const html = readDist('partners/santiago-martinez/index.html');
  const articleMatch = html.match(/<article class="partner-dossier">([\s\S]*?)<\/article>/);
  assert.ok(articleMatch, 'Expected <article class="partner-dossier">');
  const dossier = articleMatch[1];

  assert.ok(dossier.includes(`href="${contact.whatsapp}"`), 'Expected WhatsApp link');
  assert.ok(dossier.includes(`href="tel:${contact.phone}"`), 'Expected phone link');
  assert.ok(dossier.includes(`href="mailto:${contact.email}"`), 'Expected email link');
  assert.ok(dossier.includes('data-contact-method="whatsapp"'), 'Expected WhatsApp as the primary method');
  assert.equal(dossier.includes('a través de Google Calendar'), false, 'Calendar note must not sit next to direct contact');
  assert.ok(dossier.includes('portrait-cutout--soft-sides'), 'Expected soft-sides blend on Santiago portrait');
  assert.ok(dossier.includes('data-hero-primary-cta'), 'Expected data-hero-primary-cta on Santiago dossier');
});

test('dossier falls back to booking for a partner without WhatsApp', () => {
  assert.match(source('src/pages/partners/[slug].astro'), /data\.contact\?\.whatsapp \?\? booking\.url/);
});

test('hidden mobile bar takes its links out of the focus order', () => {
  const css = source('src/styles/components.css');
  assert.match(css, /body\.has-hero-cta \.mobile-sticky-bar \{[^}]*visibility: hidden/);
  assert.match(css, /body\.has-hero-cta\.is-sticky-bar-visible \.mobile-sticky-bar \{[^}]*visibility: visible/);
});

test('cookies page discloses GA4 honestly while remaining noindex and script-free', () => {
  const html = readDist('cookies/index.html');
  assert.match(html, /Google Analytics 4/);
  assert.match(html, /gtag\.js/);
  assert.match(html, /name="robots" content="noindex, follow"/);
  assert.equal(html.includes('googletagmanager.com/gtag/js'), false, 'noindex cookies page must not load gtag.js');
});

test('homepage satisfies Variante A content, copy, accessibility, and CTA requirements', () => {
  const html = readDist('index.html');
  assert.match(html, /Tu patrimonio en Madrid,/);
  assert.match(html, /Federación de Asociaciones Inmobiliarias \(FAI\)/);
  assert.match(html, /Bolsa de Propiedades Inmobiliarias de Madrid \(BPI Madrid\)/);
  assert.match(html, /no sustituye asesoramiento jurídico ni fiscal especializado/i);
  assert.match(html, /revisión documental rigurosa, contratos claros/i);
  assert.equal(/contratos bien blindados/i.test(html), false, 'Forbidden phrase found on homepage');
  assert.equal(html.includes('class="eyebrow"'), false, 'Homepage must have zero eyebrow classes');
  assert.equal(html.includes('downloads/guia-herencias-inmobiliarias.pdf'), false, 'Homepage must keep Herencias PDF behind the Herencias page');
  assert.ok(html.includes('herencias-inmobiliarias/'), 'Homepage must link to the Herencias page');
  assert.ok(readDist('herencias-inmobiliarias/index.html').includes('downloads/guia-herencias-inmobiliarias.pdf'), 'Herencias page must offer PDF download');
  assert.ok(html.includes('id="hero-monogram-replay"'), 'Expected interactive monogram replay button behind hero portrait');
  assert.equal(html.includes('ap-home-hero__monogram'), false, 'Homepage hero must not render duplicate static monogram');
  assert.ok(html.includes('viewBox="0 0 104.15306 100.81369"'), 'Expected official A&P monogram viewBox in homepage hero');
  assert.ok(html.includes('pathLength="1"'), 'Expected traced monogram pathLength="1" in homepage hero');
  assert.ok(html.includes('data-cta-location="home-hero"'), 'Expected home-hero CTA location');
  assert.ok(html.includes('data-cta-location="mobile-bar"'), 'Expected mobile-bar CTA location');
  assert.ok(html.includes('id="mobile-drawer"'), 'Expected native mobile dialog drawer');
  assert.ok(html.includes('class="skip-link"'), 'Expected skip-link');
  // Phase 1b narrative anchors matching BaseLayout nav links
  assert.ok(html.includes('id="firma"'), 'Expected #firma anchor on Scene 2');
  assert.ok(html.includes('id="servicios"'), 'Expected #servicios anchor on Scene 3');
  assert.ok(html.includes('id="contacto"'), 'Expected #contacto anchor on Scene 6');
  // Diagram #1 (Intermediación tradicional vs. Representación A&P)
  assert.match(html, /Intermediación tradicional/);
  assert.match(html, /Representación Alfaro &amp; Partners/);
  assert.match(html, /Tú \+ A&amp;P/);
  assert.match(html, /Se centra en la persona/);
  assert.match(html, /Aporta valor antes de decidir/);
  assert.match(html, /Nunca recomendaremos vender una vivienda si creemos que existe una alternativa mejor/);
  assert.equal(html.includes('ap-decision__audience'), false, 'Home decisions must not include eyebrow-like audience labels');
  assert.ok(html.includes('data-hero-primary-cta'), 'Expected data-hero-primary-cta for sticky bar gating');
  assert.ok(html.includes('has-hero-cta'), 'Expected progressive sticky bar gating script');
  // Diagram #2 (Unified hub: 1 interlocutor -> Red coordinada, zero duplicate partner cards)
  assert.match(html, /1 único interlocutor/);
  assert.match(html, /No es una franquicia/);
  assert.match(html, /Núcleo interno:/);
  assert.equal(html.includes('ap-partners-bridge__grid'), false, 'Partners hub must not duplicate cards below');
  assert.equal(html.includes('ap-partner-teaser'), false, 'Partners hub must not render duplicate teaser cards');
  assert.ok(html.includes('ap-hub-card'), 'Expected unified ap-hub-card nodes');
  assert.ok(html.includes('data-partner-detail="lora-galeva"'), 'Expected in-place detail panel for Lora Galeva');
  assert.ok(html.includes('data-partner-detail="santiago-martinez"'), 'Expected in-place detail panel for Santiago Martínez');
  assert.ok(html.includes('ap-hub__rails--desktop'), 'Expected desktop horizontal hub SVG rails');
  assert.ok(html.includes('ap-hub__rails--mobile'), 'Expected mobile vertical hub SVG rails');
  assert.match(html, /Agente Inmobiliario Registrado \(AIR\)/);
  assert.match(html, /COAPI, nº 2108/);
  assert.match(html, /1994/);
  // Closing CTA uses primary gold button
  assert.match(html, /id="contacto"[\s\S]*?data-cta-location="home-footer"[\s\S]*?btn btn--primary btn--lg/);
  // Contextual topic routing hooks
  assert.ok(html.includes('data-contact-topic="vender"'), 'Expected contextual contact topic for vender');
  assert.ok(html.includes('data-contact-topic="alquilar"'), 'Expected contextual contact topic for alquilar');
  assert.ok(html.includes('data-contact-topic="comprar"'), 'Expected contextual contact topic for comprar');
  // Dynamic verified press count and single dominant storefront photo
  assert.match(html, /24 referencias publicadas/);
  assert.ok(html.includes('fachada-narvaez-31'), 'Expected fachada-narvaez-31 on Home close');
  assert.equal(html.includes('sala-narvaez-31'), false, 'Home close must drop sala-narvaez-31 (motivational vinyl)');
  assert.equal(html.includes('rotulo-alfaro-partners'), false, 'Home close must drop duplicate rotulo-alfaro-partners');
  assert.match(html, /9 pasos ordenados/);
  assert.match(html, /sábados cerrados en festivos/);

  const actualidadHtml = readDist('actualidad/index.html');
  assert.equal(/Entrada de ejemplo/i.test(actualidadHtml), false, 'Actualidad must not ship placeholder text');
  assert.equal(/Pieza seleccionada como ejemplo/i.test(actualidadHtml), false, 'Actualidad must not ship placeholder text');
  assert.ok(actualidadHtml.includes('viewBox="0 0 104.15306 100.81369"'), 'Actualidad hero must render official traced A&P monogram');
  assert.equal(actualidadHtml.includes('media-hub-hero__mark'), false, 'Actualidad hero must replace legacy >AP< text box');
  assert.ok(actualidadHtml.includes('ap-press-mastheads'), 'Actualidad must render press authority mastheads');
  assert.ok(actualidadHtml.includes('ap-mark--cope'), 'Actualidad must render COPE masthead mark');
  assert.ok(actualidadHtml.includes('ap-mark--ser'), 'Actualidad must render Cadena SER masthead mark');

  // Scrolled compact header wordmark-to-monogram morph on shared BaseLayout
  for (const page of ['index.html', 'actualidad/index.html', 'partners/index.html']) {
    const pageHtml = readDist(page);
    assert.ok(pageHtml.includes('data-site-header'), `Expected data-site-header on ${page}`);
    assert.ok(pageHtml.includes('brand__monogram'), `Expected brand__monogram morph target on ${page}`);
  }

  // Home press authority mastheads
  assert.ok(html.includes('ap-press-mastheads'), 'Home must render press authority mastheads');
  assert.ok(html.includes('ap-mark--cope'), 'Home must render COPE masthead mark');
  assert.ok(html.includes('ap-mark--forbes'), 'Home must render Forbes masthead mark');
  assert.ok(html.includes('ap-mark--idealista'), 'Home must render idealista/news masthead mark');

  // Cinematic architectural zone heroes
  for (const zonePage of [
    'zonas/retiro/index.html',
    'zonas/ibiza/index.html',
    'zonas/barrio-de-salamanca/index.html',
  ]) {
    const zoneHtml = readDist(zonePage);
    assert.ok(zoneHtml.includes('ap-zone-hero'), `Expected cinematic ap-zone-hero on ${zonePage}`);
    assert.ok(zoneHtml.includes('data-hero-primary-cta'), `Expected data-hero-primary-cta on ${zonePage}`);
    assert.equal(zoneHtml.includes('class="eyebrow"'), false, `Zone page ${zonePage} must have zero legacy eyebrow classes`);
  }
  assert.ok(readDist('zonas/index.html').includes('ap-zones-hub-grid'), 'Expected equal 3-column architectural cards on /zonas/');
});

test('partners directory and dossiers include tracking attributes and zero eyebrows', () => {
  const directory = readDist('partners/index.html');
  assert.equal(directory.includes('class="eyebrow"'), false, 'Partners directory must have zero eyebrows');
  assert.ok(directory.includes('data-cta-location="partners-card"'), 'Expected partners-card CTA location');
  assert.ok(directory.includes('Partner Originador'), 'Expected Partner Originador explanation');
  assert.ok(directory.includes('48 horas laborables'), 'Expected 48h SLA');
  assert.ok(directory.includes('portrait-cutout--soft-sides'), 'Expected soft-sides blend on Santiago card');

  const lora = readDist('partners/lora-galeva/index.html');
  assert.equal(lora.includes('class="eyebrow"'), false, 'Lora dossier must have zero eyebrows');
  assert.ok(lora.includes('data-cta-location="partner-hero"'), 'Expected partner-hero CTA location');
  assert.ok(lora.includes('data-cta-location="partner-facts"'), 'Expected partner-facts CTA location');
  assert.ok(lora.includes('data-cta-location="partner-footer"'), 'Expected partner-footer CTA location');
  assert.ok(lora.includes('data-contact-method="website"'), 'Expected tracked website method');
  assert.ok(lora.includes('data-contact-method="maps"'), 'Expected tracked maps method');
  assert.ok(
    lora.includes('Colegio Oficial de Agentes de la Propiedad Inmobiliaria de Madrid (COAPI, nº 2108)'),
    'Expected plain-Spanish COAPI label on Lora dossier',
  );

  const augusto = readDist('partners/augusto-zeolite/index.html');
  assert.ok(augusto.includes('Agente Inmobiliario Registrado (AIR)'), 'Expected plain-Spanish AIR label');
  assert.ok(augusto.includes('Bolsa de Propiedades Inmobiliarias de Madrid (BPI Madrid)'), 'Expected plain-Spanish BPI label');
});

test('built assets exclude Variante B 3D props and preserve restored prod obsidian texture', () => {
  const astroDir = join(DIST, '_astro');
  const assets = existsSync(astroDir) ? readdirSync(astroDir) : [];
  assert.equal(assets.some((name) => name.includes('05-monolito')), false, 'Monolith asset must not ship');
  assert.equal(assets.some((name) => name.includes('06-brujula')), false, 'Compass asset must not ship');

  const cssFiles = assets.filter((name) => name.endsWith('.css'));
  assert.ok(cssFiles.length >= 1, 'Expected built CSS files in dist/_astro');
  let sawGoldVeins = false;
  let sawStoneGrain = false;
  for (const file of cssFiles) {
    const css = readFileSync(join(astroDir, file), 'utf8');
    if (css.includes('feDisplacementMap') && css.includes("width='2400'")) {
      sawGoldVeins = true;
    }
    if (css.includes('feTurbulence') && css.includes("width='420'")) {
      sawStoneGrain = true;
    }
  }
  assert.equal(sawGoldVeins, true, 'Expected restored prod 2400px feDisplacementMap gold veins on .obsidian::before');
  assert.equal(sawStoneGrain, true, 'Expected restored prod 420px feTurbulence stone grain on .obsidian::after');
});

const source = (p: string): string => readFileSync(join(import.meta.dirname, '..', p), 'utf8');

test('dossier soft-sides mask box matches the painted portrait', () => {
  const rule = source('src/styles/partners.css')
    .match(/\.partner-hero__portrait img\.portrait-cutout--soft-sides\s*\{([^}]*)\}/)?.[1] ?? '';
  assert.match(rule, /width:\s*auto/);
});

test('press marks never render text under 12px', () => {
  const rules = source('src/styles/components.css').matchAll(/(\.ap-mark[^{}]*)\{([^}]*)\}/g);
  for (const [, selector, body] of rules) {
    const size = body.match(/font-size:\s*([^;]+);/)?.[1].trim();
    if (!size || size.startsWith('max(12px,')) continue;
    const value = parseFloat(size);
    // The smallest mark context (.ap-source-mark--sm) is 13px.
    const px = size.endsWith('px') ? value : size.endsWith('rem') ? value * 16 : value * 13;
    assert.ok(px >= 12, `${selector.trim()}: ${size}`);
  }
});

test('actualidad only advertises LinkedIn when it lists LinkedIn entries', () => {
  const html = readDist('actualidad/index.html');
  assert.doesNotMatch(html, /vídeo, LinkedIn y artículos/);
});

test('Libre Baskerville ships a real 700 face', () => {
  assert.match(source('astro.config.mjs'), /weights:\s*\[400, 700\]/);
});

test('mobile sticky bar waits for the property hero to leave the screen', () => {
  assert.match(source('src/layouts/BaseLayout.astro'), /querySelector\('\[data-hero-primary-cta\], \.property-hero'\)/);
});

test('Santiago side fade spans at least 12% on each edge', () => {
  for (const file of ['src/styles/components.css', 'src/styles/partners.css']) {
    const stops = [...source(file).matchAll(/linear-gradient\(to right, transparent 0%, #000 (\d+)%, #000 (\d+)%/g)];
    assert.ok(stops.length > 0, file);
    for (const [, start, end] of stops) assert.ok(Number(start) >= 12 && Number(end) <= 88, `${file}: ${start}/${end}`);
  }
});
