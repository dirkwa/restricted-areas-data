/**
 * Site-level corrections to Navigator records (corrections.json), applied to the
 * raw feature before decoding so every derived field agrees with them.
 *
 * Each correction carries a guard, so it stands only while upstream still holds
 * the error: a code is replaced only while it equals the recorded `upstream`
 * value, and a component is dropped only while the site keeps another one. A
 * correction whose guard no longer matches is reported as stale, never applied.
 */

import bbox from '@turf/bbox'
import { ALL_CODED_COLUMNS } from './decode.mjs'

const CODED = new Set(ALL_CODED_COLUMNS)
const CODE_VALUES = new Set([0, 1, 2, 3, null])

function assertCode(siteId, column, value) {
  if (!CODE_VALUES.has(value)) {
    throw new Error(`corrections: ${siteId}.${column}: ${JSON.stringify(value)} is not a code`)
  }
}

function assertBox(siteId, box) {
  const valid =
    Array.isArray(box) &&
    box.length === 4 &&
    box.every((n) => typeof n === 'number' && Number.isFinite(n)) &&
    box[0] < box[2] &&
    box[1] < box[3]
  if (!valid)
    throw new Error(`corrections: ${siteId}: within must be [minLon, minLat, maxLon, maxLat]`)
}

function isObject(v) {
  return typeof v === 'object' && v !== null && !Array.isArray(v)
}

/** Validate corrections.json; a malformed entry fails the build rather than being skipped. */
export function parseCorrections(doc) {
  const entries = doc?.sites
  if (!isObject(entries)) throw new Error('corrections: sites must be an object')
  const sites = new Map()
  for (const [siteId, entry] of Object.entries(entries)) {
    if (!isObject(entry)) throw new Error(`corrections: ${siteId} must be an object`)
    const codes = Object.entries(entry.codes ?? {})
    for (const [column, { upstream, corrected }] of codes) {
      if (!CODED.has(column))
        throw new Error(`corrections: ${siteId}: ${column} is not a coded column`)
      assertCode(siteId, column, upstream)
      assertCode(siteId, column, corrected)
    }
    const dropWithin = (entry.dropComponents ?? []).map(({ within }) => {
      assertBox(siteId, within)
      return within
    })
    if (codes.length === 0 && dropWithin.length === 0) {
      throw new Error(`corrections: ${siteId} corrects nothing`)
    }
    sites.set(siteId, { codes, dropWithin })
  }
  return sites
}

function codeOf(v) {
  if (v === null || v === undefined) return null
  const n = typeof v === 'string' && v.trim() !== '' ? Number(v) : v
  return Number.isFinite(n) ? n : v
}

function inside(inner, outer) {
  return (
    inner[0] >= outer[0] && inner[1] >= outer[1] && inner[2] <= outer[2] && inner[3] <= outer[3]
  )
}

function polygons(geometry) {
  if (geometry?.type === 'Polygon') return [geometry.coordinates]
  if (geometry?.type === 'MultiPolygon') return geometry.coordinates
  return []
}

function dropComponents(geometry, boxes, stale) {
  let current = polygons(geometry)
  let dropped = 0
  for (const box of boxes) {
    const kept = current.filter(
      (rings) => !inside(bbox({ type: 'Polygon', coordinates: rings }), box)
    )
    if (kept.length === current.length || kept.length === 0) {
      stale.push(`component within [${box.join(', ')}]`)
      continue
    }
    dropped += current.length - kept.length
    current = kept
  }
  if (dropped === 0) return { geometry, dropped }
  const next =
    current.length === 1
      ? { type: 'Polygon', coordinates: current[0] }
      : { type: 'MultiPolygon', coordinates: current }
  return { geometry: next, dropped }
}

/**
 * Apply the correction for this feature's site, if any. Returns the feature
 * (a corrected copy when something applied), the number of codes replaced and
 * components dropped, and a description of each correction whose guard failed.
 */
export function applyCorrections(feature, sites) {
  const props = feature?.properties ?? {}
  const siteId = String(props.SITE_ID ?? props.site_id ?? '')
  const correction = sites.get(siteId)
  if (!correction) return { feature, codes: 0, components: 0, stale: [] }

  const stale = []
  const changed = {}
  for (const [column, { upstream, corrected }] of correction.codes) {
    if (codeOf(props[column]) === upstream) changed[column] = corrected
    else stale.push(`${column} is ${JSON.stringify(props[column])}, not ${upstream}`)
  }
  const { geometry, dropped } = dropComponents(feature.geometry, correction.dropWithin, stale)
  const codes = Object.keys(changed).length
  if (codes === 0 && dropped === 0) return { feature, codes, components: 0, stale }
  return {
    feature: { ...feature, properties: { ...props, ...changed }, geometry },
    codes,
    components: dropped,
    stale
  }
}
