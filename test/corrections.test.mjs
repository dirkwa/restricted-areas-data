import { describe, it, expect } from 'vitest'
import fs from 'node:fs'
import { fileURLToPath } from 'node:url'
import { dirname, join } from 'node:path'

import { applyCorrections, parseCorrections } from '../bin/lib/corrections.mjs'
import { processFeature } from '../bin/normalize.mjs'

const __dirname = dirname(fileURLToPath(import.meta.url))
const CORRECTIONS = join(__dirname, '..', 'corrections.json')

function square(lon, lat, size = 0.1) {
  return [
    [
      [lon, lat],
      [lon + size, lat],
      [lon + size, lat + size],
      [lon, lat + size],
      [lon, lat]
    ]
  ]
}

function site(properties, geometry) {
  return {
    type: 'Feature',
    properties: {
      SITE_ID: 'S1',
      site_name: 'Test',
      category_name: 'Marine Protected Area',
      ...properties
    },
    geometry: geometry ?? { type: 'Polygon', coordinates: square(0, 0) }
  }
}

const twoPlaces = {
  type: 'MultiPolygon',
  coordinates: [square(-82.6, 27.5), square(-85.4, 29.7)]
}

describe('parseCorrections', () => {
  it('accepts the corrections.json in the repository', () => {
    const sites = parseCorrections(JSON.parse(fs.readFileSync(CORRECTIONS, 'utf8')))
    expect(sites.size).toBeGreaterThan(0)
  })

  it('rejects a sites container that is not an object', () => {
    for (const sites of [false, [], null, undefined]) {
      expect(() => parseCorrections({ sites })).toThrow(/sites must be an object/)
    }
    expect(() => parseCorrections({ sites: { S1: null } })).toThrow(/must be an object/)
    expect(parseCorrections({ sites: {} }).size).toBe(0)
  })

  it('rejects a column that is not coded', () => {
    const doc = { sites: { S1: { codes: { site_name: { upstream: 0, corrected: 1 } } } } }
    expect(() => parseCorrections(doc)).toThrow(/not a coded column/)
  })

  it('rejects a value outside the coding key', () => {
    const doc = { sites: { S1: { codes: { anchoring: { upstream: 0, corrected: 4 } } } } }
    expect(() => parseCorrections(doc)).toThrow(/not a code/)
  })

  it('rejects a malformed box', () => {
    const doc = { sites: { S1: { dropComponents: [{ within: [1, 1, 0, 0] }] } } }
    expect(() => parseCorrections(doc)).toThrow(/within/)
  })

  it('rejects an entry that corrects nothing', () => {
    expect(() => parseCorrections({ sites: { S1: { note: 'x' } } })).toThrow(/corrects nothing/)
  })
})

describe('applyCorrections', () => {
  const codes = parseCorrections({
    sites: { S1: { codes: { anchoring: { upstream: 0, corrected: 1 } } } }
  })

  it('replaces a code while upstream still has the recorded value', () => {
    const result = applyCorrections(site({ anchoring: 0 }), codes)
    expect(result.feature.properties.anchoring).toBe(1)
    expect(result).toMatchObject({ codes: 1, stale: [] })
  })

  it('reads a stringified upstream code like the decoder does', () => {
    expect(applyCorrections(site({ anchoring: '0' }), codes).feature.properties.anchoring).toBe(1)
  })

  it('leaves a code that upstream has changed and reports the correction stale', () => {
    const input = site({ anchoring: 2 })
    const result = applyCorrections(input, codes)
    expect(result.feature).toBe(input)
    expect(result.codes).toBe(0)
    expect(result.stale).toHaveLength(1)
  })

  it('leaves other sites alone', () => {
    const input = site({ SITE_ID: 'S2', anchoring: 0 })
    expect(applyCorrections(input, codes)).toEqual({
      feature: input,
      codes: 0,
      components: 0,
      stale: []
    })
  })

  const drop = parseCorrections({
    sites: { S1: { dropComponents: [{ within: [-85.6, 29.5, -85.1, 30.1] }] } }
  })

  it('drops the component inside the box and keeps the rest', () => {
    const result = applyCorrections(site({}, twoPlaces), drop)
    expect(result.components).toBe(1)
    expect(result.feature.geometry).toEqual({ type: 'Polygon', coordinates: square(-82.6, 27.5) })
  })

  it('never drops the last component', () => {
    const only = { type: 'Polygon', coordinates: square(-85.4, 29.7) }
    const result = applyCorrections(site({}, only), drop)
    expect(result.feature.geometry).toBe(only)
    expect(result.stale).toHaveLength(1)
  })

  it('reports the drop stale once upstream no longer has that component', () => {
    const fixed = { type: 'Polygon', coordinates: square(-82.6, 27.5) }
    const result = applyCorrections(site({}, fixed), drop)
    expect(result.components).toBe(0)
    expect(result.stale).toHaveLength(1)
  })
})

describe('processFeature with corrections', () => {
  const sites = parseCorrections({
    sites: {
      S1: {
        codes: { anchoring: { upstream: 0, corrected: 1 } },
        dropComponents: [{ within: [-85.6, 29.5, -85.1, 30.1] }]
      }
    }
  })

  it('decodes the corrected code and emits only the kept component', () => {
    const result = processFeature(site({ anchoring: 0 }, twoPlaces), sites)
    expect(result.full).toHaveLength(1)
    expect(JSON.parse(result.full[0].properties.restrictions).anchoring).toBe('prohibited')
    expect(JSON.parse(result.full[0].properties.raw).anchoring).toBe('prohibited')
    expect(result.corrections).toEqual({ codes: 1, components: 1, stale: [] })
  })
})
