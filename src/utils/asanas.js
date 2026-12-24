import {
  getAllAsanas as getStaticAllAsanas,
  getAsanaById as getStaticAsanaById,
  resolveCanonicalAsanaId,
  getAllAsanaIdsIncludingAliases,
  ASANA_ALIASES,
} from '@/data/asanas-registry';

export { resolveCanonicalAsanaId, getAllAsanaIdsIncludingAliases, ASANA_ALIASES };

export function getAllAsanas() {
  return getStaticAllAsanas();
}

export function getAsanaById(id) {
  return getStaticAsanaById(id);
}
