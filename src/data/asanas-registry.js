/**
 * Static asana registry — explicitly imports all pose config JSON files.
 *
 * WHY THIS EXISTS:
 * The previous approach used Node.js fs.readdirSync/fs.readFileSync to read
 * public/asanas/ at runtime. This works locally but FAILS on Vercel because
 * dynamic filesystem reads are not statically traceable by the bundler —
 * so the JSON files are not included in the serverless function package.
 *
 * By using explicit static imports, Next.js can trace every file at build time
 * and bundle them correctly for all deployment platforms including Vercel.
 *
 * To add a new pose: add its folder under public/asanas/ AND add an import here.
 */

import tadasana from '../../public/asanas/tadasana/config.json';
import balasana from '../../public/asanas/balasana/config.json';
import bhujangasana from '../../public/asanas/bhujangasana/config.json';
import catCowFlow from '../../public/asanas/cat-cow-flow/config.json';
import suryaNamaskar from '../../public/asanas/surya-namaskar/config.json';
import trikonasana from '../../public/asanas/trikonasana/config.json';
import utkatasana from '../../public/asanas/utkatasana/config.json';
import vrikshasana from '../../public/asanas/vrikshasana/config.json';
import adhoMukhaSvanasana from '../../public/asanas/adho-mukha-svanasana/config.json';
import savasana from '../../public/asanas/savasana/config.json';
import virasana from '../../public/asanas/virasana/config.json';
import baddhaKonasana from '../../public/asanas/baddha-konasana/config.json';
import setuBandhasana from '../../public/asanas/setu-bandhasana/config.json';
import paschimottanasana from '../../public/asanas/paschimottanasana/config.json';
import virabhadrasana1 from '../../public/asanas/virabhadrasana-1/config.json';
import kumbhakasana from '../../public/asanas/kumbhakasana/config.json';
import dhanurasana from '../../public/asanas/dhanurasana/config.json';
import ardhaMatsyendrasana from '../../public/asanas/ardha-matsyendrasana/config.json';
import matsyasana from '../../public/asanas/matsyasana/config.json';
import virabhadrasana2 from '../../public/asanas/virabhadrasana-2/config.json';
import anjaneyasana from '../../public/asanas/anjaneyasana/config.json';
import garudasana from '../../public/asanas/garudasana/config.json';
import navasana from '../../public/asanas/navasana/config.json';
import malasana from '../../public/asanas/malasana/config.json';
import utkataKonasana from '../../public/asanas/utkata-konasana/config.json';

/**
 * Backward-compatibility aliases mapping legacy/duplicate IDs to their canonical ID.
 * `virabhadrasana-2` is canonical (Intermediate, 6 steps, 5 validated rules);
 * `virabhadrasana-ii` is preserved as an alias so existing URLs and references continue to work.
 */
export const ASANA_ALIASES = {
  'virabhadrasana-ii': 'virabhadrasana-2',
};

/** All canonical asanas in display order (no duplicate pose names) */
export const ALL_ASANAS = [
  tadasana,
  balasana,
  bhujangasana,
  catCowFlow,
  vrikshasana,
  adhoMukhaSvanasana,
  savasana,
  virasana,
  baddhaKonasana,
  setuBandhasana,
  malasana,
  paschimottanasana,
  suryaNamaskar,
  utkatasana,
  trikonasana,
  virabhadrasana1,
  kumbhakasana,
  dhanurasana,
  ardhaMatsyendrasana,
  matsyasana,
  virabhadrasana2,
  anjaneyasana,
  garudasana,
  navasana,
  utkataKonasana,
];

/**
 * Resolves a legacy alias ID to its canonical asana ID.
 * @param {string} id
 * @returns {string}
 */
export function resolveCanonicalAsanaId(id) {
  if (typeof id !== 'string') return id;
  return ASANA_ALIASES[id] ?? id;
}

/**
 * Returns all canonical asana IDs plus compatibility alias IDs (for static route params).
 * @returns {string[]}
 */
export function getAllAsanaIdsIncludingAliases() {
  return [...ALL_ASANAS.map((a) => a.id), ...Object.keys(ASANA_ALIASES)];
}

/**
 * Look up a single asana by its canonical ID or compatibility alias.
 * @param {string} id
 * @returns {object|null}
 */
export function getAsanaById(id) {
  const canonicalId = resolveCanonicalAsanaId(id);
  return ALL_ASANAS.find((a) => a.id === canonicalId) ?? null;
}

/**
 * Return every asana (used by the home page listing).
 * @returns {object[]}
 */
export function getAllAsanas() {
  return ALL_ASANAS;
}
