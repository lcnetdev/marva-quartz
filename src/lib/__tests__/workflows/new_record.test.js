import { describe, expect, test, vi, beforeEach } from 'vitest'
import { createPinia } from 'pinia'
import { createApp } from 'vue'

import { useProfileStore } from '@/stores/profile'
import { usePreferenceStore } from '@/stores/preference'
import { useWorkflowStore, MAX_NEW_RECORDS } from '@/stores/workflow'
import utilsBlankRecord from '@/lib/utils_blank_record'
import utilsNetwork from '@/lib/utils_network'
import utilsRDF from '@/lib/utils_rdf'

const fs = require('fs')

const pinia = createPinia()
const app = createApp()
app.use(pinia)

// the profiles come from the globalSetup, which downloads them once
useProfileStore().profiles = JSON.parse(fs.readFileSync('public/profiles.json', 'utf8'))
useProfileStore().rtLookup = JSON.parse(fs.readFileSync('public/rtLookup.json', 'utf8'))
usePreferenceStore().catInitals = 'TestUser'
usePreferenceStore().catCode = 'TestCode'

const MONOGRAPH = 'lc:RT:bf2:Monograph:Instance'
const WORK = 'lc:RT:bf2:Monograph:Work'
const BF = 'http://id.loc.gov/ontologies/bibframe/'
const VALUE = 'http://www.w3.org/1999/02/22-rdf-syntax-ns#value'
const ADMIN = 'id_loc_gov_ontologies_bibframe_adminmetadata'

/** Every @guid in a record */
function guidsOf(profile){
  return (JSON.stringify(profile.rt).match(/"@guid":"[^"]+"/g) || [])
}

/** The 001 a blank record carries, the local identifier of its admin metadata */
function idInRecord(profile){
  let admin = profile.rt[MONOGRAPH].pt[ADMIN].userValue[BF + 'adminMetadata'][0]
  return admin[BF + 'identifiedBy'][0][VALUE][0][VALUE]
}

describe('a new blank (origbf) record, the load screen\'s recipe (lib/utils_blank_record.js)', () => {

  test('the record keeping fields, the ids and the links between the Work and the Instance', () => {
    let record = utilsBlankRecord.build(MONOGRAPH, '2026000123')
    expect(record.eId).toMatch(/^e\d+$/)
    expect(record.neweId).toBe(true)
    expect(record.marvaLocalId).toBe('2026000123')
    expect(record.newResource).toBe(true)
    expect(record.status).toBe('unposted')
    expect(record.procInfo).toBe('update instance')
    expect(record.user).toBe('TestUser (TestCode)')

    expect(record.rt[WORK].URI).toBe('http://id.loc.gov/resources/works/' + record.eId)
    expect(record.rt[MONOGRAPH].URI).toBe('http://id.loc.gov/resources/instances/' + record.eId)
    let instanceOf = Object.values(record.rt[MONOGRAPH].pt).filter((pt) => { return pt.propertyURI == BF + 'instanceOf' })[0]
    expect(instanceOf.userValue[BF + 'instanceOf'][0]['@id']).toBe(record.rt[WORK].URI)
  })

  test('the admin metadata carries the record id, as the primary one, at the end of the Instance', () => {
    let record = utilsBlankRecord.build(MONOGRAPH, '2026000123')
    let pt = record.rt[MONOGRAPH].pt[ADMIN]
    expect(pt.adminMetadataType).toBe('primary')
    expect(idInRecord(record)).toBe('2026000123')
    let admin = pt.userValue[BF + 'adminMetadata'][0]
    expect(admin[BF + 'status'][0]['@id']).toBe('http://id.loc.gov/vocabulary/mstatus/n')
    expect(admin['http://id.loc.gov/ontologies/bflc/encodingLevel'][0]['@id']).toBe('http://id.loc.gov/vocabulary/menclvl/5')
    expect(admin['http://id.loc.gov/ontologies/bflc/catalogerId'][0]['http://id.loc.gov/ontologies/bflc/catalogerId']).toBe('TestCode')
    expect(record.rt[MONOGRAPH].ptOrder.at(-1)).toBe(ADMIN)
    // the Work does not get one
    expect(record.rt[WORK].pt[ADMIN]).toBeUndefined()
  })

  test('a Monograph starts with two more identifier fields, right after the first', () => {
    let record = utilsBlankRecord.build(MONOGRAPH, '2026000123')
    let order = record.rt[MONOGRAPH].ptOrder
    let first = order.indexOf('id_loc_gov_ontologies_bibframe_identifiedBy__identifiers')
    expect(first).toBeGreaterThan(-1)
    expect(order[first + 1]).toBe('id_loc_gov_ontologies_bibframe_identifiedBy__identifiers_1')
    expect(order[first + 2]).toBe('id_loc_gov_ontologies_bibframe_identifiedBy__identifiers_2')
    expect(record.rt[MONOGRAPH].pt['id_loc_gov_ontologies_bibframe_identifiedBy__identifiers_2'].userValue[BF + 'identifiedBy'][0]['@type']).toBe(BF + 'Isbn')
  })

  test('the profile itself is left alone, and a profile that is not loaded gives nothing', () => {
    let before = JSON.stringify(useProfileStore().profiles)
    utilsBlankRecord.build(MONOGRAPH, '2026000123', { uniqueGuids: true })
    expect(JSON.stringify(useProfileStore().profiles)).toBe(before)
    expect(utilsBlankRecord.build('lc:RT:bf2:NoSuchThing:Instance', '2026000123')).toBe(null)
  })

  test('with uniqueGuids two records share no @guid (without, they share the profile\'s)', () => {
    let a = utilsBlankRecord.build(MONOGRAPH, '1', { uniqueGuids: true })
    let b = utilsBlankRecord.build(MONOGRAPH, '2', { uniqueGuids: true })
    let all = guidsOf(a).concat(guidsOf(b))
    expect(guidsOf(a).length).toBeGreaterThan(50)
    expect(new Set(all).size).toBe(all.length)

    let c = utilsBlankRecord.build(MONOGRAPH, '3')
    let d = utilsBlankRecord.build(MONOGRAPH, '4')
    let shared = guidsOf(c).filter((g) => { return guidsOf(d).includes(g) })
    expect(shared.length).toBeGreaterThan(50)
  })

  test('eIds are never the same twice, even made in the same millisecond', () => {
    let ids = []
    for (let i = 0; i < 200; i++){ ids.push(utilsBlankRecord.newEId()) }
    expect(new Set(ids).size).toBe(200)
    expect(utilsBlankRecord.build(MONOGRAPH, '1', { eId: 'e123' }).eId).toBe('e123')
  })

  test('what the backend answers when it has no id to give is not taken for one', () => {
    expect(utilsBlankRecord.isRealId('2026000123')).toBe(true)
    expect(utilsBlankRecord.isRealId('0000000000')).toBe(false)
    expect(utilsBlankRecord.isRealId('!!testValue!!')).toBe(false)
    expect(utilsBlankRecord.isRealId('')).toBe(false)
    expect(utilsBlankRecord.isRealId(undefined)).toBe(false)
    expect(utilsBlankRecord.isRealId(null)).toBe(false)
  })
})

describe('Workflows: new blank records from the Actions menu (workflowStore.addNewRecords)', () => {

  let nextId
  let saved
  let events

  /** A new empty sheet of the Monograph workflow, open */
  async function openNewSheet(){
    let wf = useWorkflowStore()
    await wf.init()
    let sessionId = await wf.startSession('builtin-monograph-common-fields', 'test sheet')
    expect(await wf.openSession(sessionId)).toBe(true)
    return sessionId
  }

  beforeEach(() => {
    vi.restoreAllMocks()
    window.localStorage.clear()
    nextId = 2026000100
    saved = {}
    events = []
    vi.spyOn(utilsNetwork, 'getMarva001').mockImplementation(async () => { return String(nextId++) })
    vi.spyOn(utilsNetwork, 'saveRecord').mockImplementation(async (xml, eId) => { saved[eId] = xml; return true })
    vi.spyOn(utilsNetwork, 'loadSavedRecord').mockImplementation(async (eId) => { return saved[eId] || null })
    vi.spyOn(utilsNetwork, 'logEvent').mockImplementation(async (username, eventType, opts) => { events.push({ eventType: eventType, opts: opts }); return true })
    // a default value whose type is not in the profile would be asked from the network
    vi.spyOn(utilsRDF, 'suggestTypeNetwork').mockImplementation(async () => { return false })
    vi.spyOn(window, 'alert').mockImplementation(() => {})
  })

  test('each record gets its own id from the backend, its defaults, is logged and saved', async () => {
    let wf = useWorkflowStore()
    let sessionId = await openNewSheet()

    expect(await wf.addNewRecords(2)).toBe(2)
    let rows = wf.activeSession.rows
    expect(rows.length).toBe(2)
    expect(rows.map((r) => { return r.status })).toEqual(['ready', 'ready'])
    expect(rows.map((r) => { return r.marva001 })).toEqual(['2026000100', '2026000101'])
    expect(rows.map((r) => { return idInRecord(r.profile) })).toEqual(['2026000100', '2026000101'])
    expect(rows.map((r) => { return r.profile.marvaLocalId })).toEqual(['2026000100', '2026000101'])
    expect(rows[0].eId).not.toBe(rows[1].eId)
    expect(rows.every((r) => { return r.newRecord && r.skipGraph && r.saved && !r.dirty && r.profile.newResource && r.profile.eId === r.eId })).toBe(true)
    expect(utilsNetwork.getMarva001).toHaveBeenCalledTimes(2)

    // several records on one sheet: none of their @guids are the same
    let all = guidsOf(rows[0].profile).concat(guidsOf(rows[1].profile))
    expect(new Set(all).size).toBe(all.length)

    // the profile's defaults went in: a new classification is an LC one, assigned by LC
    let classification = Object.values(rows[1].profile.rt[WORK].pt).filter((pt) => { return pt.propertyURI == BF + 'classification' })[0]
    expect(classification.userValue[BF + 'classification'][0]['@type']).toBe(BF + 'ClassificationLcc')
    expect(JSON.stringify(classification.userValue)).toContain('http://id.loc.gov/vocabulary/organizations/dlc')

    // saved straight away, under its eId, with the backend's id in the URIs
    expect(Object.keys(saved).sort()).toEqual([rows[0].eId, rows[1].eId].sort())
    expect(saved[rows[0].eId]).toContain('http://id.loc.gov/resources/instances/2026000100')
    expect(saved[rows[1].eId]).toContain('http://id.loc.gov/resources/works/2026000101')

    // the events the load screen logs for a new record, about the new record itself
    expect(events.map((e) => { return e.eventType })).toEqual(['001_REQUESTED', 'CREATED_RECORD', '001_REQUESTED', 'CREATED_RECORD'])
    expect(events[0].opts).toMatchObject({ eId: rows[0].eId, metadata: ['2026000100'] })
    expect(events[3].opts).toMatchObject({ eId: rows[1].eId })

    // the sheet remembers them without a source to load them from
    let stored = JSON.parse(window.localStorage.getItem('marva-workflows-sessions')).filter((s) => { return s.id === sessionId })[0]
    expect(stored.rows.map((r) => { return [r.eId, r.marva001, r.newRecord, r.saved, r.sourceUrl] })).toEqual([
      [rows[0].eId, '2026000100', true, true, null],
      [rows[1].eId, '2026000101', true, true, null],
    ])
    // whatever was the editor's record before is the editor's record again
    expect(useProfileStore().activeProfile).not.toBe(rows[0].profile)
    expect(useProfileStore().activeProfile).not.toBe(rows[1].profile)
    await wf.closeSession()
  })

  test('the count is kept between 1 and the most allowed', async () => {
    let wf = useWorkflowStore()
    await openNewSheet()
    expect(await wf.addNewRecords('not a number')).toBe(1)
    expect(await wf.addNewRecords(0)).toBe(1)
    expect(wf.activeSession.rows.length).toBe(2)
    expect(MAX_NEW_RECORDS).toBeGreaterThan(1)
    await wf.closeSession()
  })

  test('no id from the backend: no record is made, and the ones still waiting are taken off', async () => {
    let wf = useWorkflowStore()
    await openNewSheet()
    // the second id can not be had (getMarva001 answers with zeros when the backend can not be reached)
    utilsNetwork.getMarva001.mockImplementationOnce(async () => { return '2026000555' }).mockImplementation(async () => { return '0000000000' })

    expect(await wf.addNewRecords(3)).toBe(1)
    expect(wf.activeSession.rows.map((r) => { return r.marva001 })).toEqual(['2026000555'])
    expect(Object.keys(saved).length).toBe(1)
    expect(wf.messages.some((m) => { return m.type == 'error' && /Could not get a record id/.test(m.text) })).toBe(true)
    await wf.closeSession()
  })

  test('reopening the sheet loads the saved record, it does not make a new one', async () => {
    let wf = useWorkflowStore()
    let sessionId = await openNewSheet()
    await wf.addNewRecords(1)
    let eId = wf.activeSession.rows[0].eId
    await wf.closeSession()

    utilsNetwork.getMarva001.mockClear()
    expect(await wf.openSession(sessionId)).toBe(true)
    await vi.waitFor(() => { expect(wf.activeSession.rows[0].status).toBe('ready') }, { timeout: 5000 })
    let row = wf.activeSession.rows[0]
    expect(row.eId).toBe(eId)
    expect(row.newRecord).toBe(true)
    expect(utilsNetwork.loadSavedRecord).toHaveBeenCalledWith(eId)
    expect(utilsNetwork.getMarva001).not.toHaveBeenCalled()
    // it is the saved record, read back: the backend's id is the Work's URI now, and in the admin metadata
    expect(row.profile.log.some((l) => { return l.action == 'loadInstanceFromSave' })).toBe(true)
    expect(row.profile.rt[WORK].URI).toBe('http://id.loc.gov/resources/works/2026000100')
    expect(JSON.stringify(row.profile.rt[MONOGRAPH].pt)).toContain('"2026000100"')
    await wf.closeSession()
  })

  test('a saved record that can not be fetched is an error, not a new empty record over the saved one', async () => {
    let wf = useWorkflowStore()
    let sessionId = await openNewSheet()
    await wf.addNewRecords(1)
    await wf.closeSession()

    utilsNetwork.loadSavedRecord.mockImplementation(async () => { return null })
    utilsNetwork.saveRecord.mockClear()
    await wf.openSession(sessionId)
    await vi.waitFor(() => { expect(wf.activeSession.rows[0].status).toBe('error') }, { timeout: 5000 })
    expect(wf.activeSession.rows[0].error).toMatch(/Could not get the saved record/)
    expect(wf.activeSession.rows[0].profile).toBe(null)
    expect(utilsNetwork.saveRecord).not.toHaveBeenCalled()
    await wf.closeSession()
  })

  test('a record that was never saved is made again with the ids it was given', async () => {
    let wf = useWorkflowStore()
    let sessionId = await openNewSheet()
    utilsNetwork.saveRecord.mockImplementation(async () => { return false })
    await wf.addNewRecords(1)
    let first = wf.activeSession.rows[0]
    expect(first.saved).toBe(false)
    let eId = first.eId
    await wf.closeSession()

    utilsNetwork.getMarva001.mockClear()
    await wf.openSession(sessionId)
    await vi.waitFor(() => { expect(wf.activeSession.rows[0].status).toBe('ready') }, { timeout: 5000 })
    let row = wf.activeSession.rows[0]
    expect(row.eId).toBe(eId)
    expect(row.profile.eId).toBe(eId)
    expect(idInRecord(row.profile)).toBe('2026000100')
    expect(utilsNetwork.getMarva001).not.toHaveBeenCalled()
    await wf.closeSession()
  })

  test('a new record\'s label follows the title typed into it', async () => {
    let wf = useWorkflowStore()
    await openNewSheet()
    await wf.addNewRecords(1)
    let row = wf.activeSession.rows[0]
    expect(row.label).toBe('New record')

    await wf.activateRow(row.id)
    let title = Object.values(row.profile.rt[MONOGRAPH].pt).filter((pt) => { return pt.propertyURI == BF + 'title' })[0]
    await useProfileStore().setValueLiteral(title['@guid'], 'new-title-value', [{ level: 0, propertyURI: BF + 'title' }, { level: 1, propertyURI: BF + 'mainTitle' }], 'A title typed in', null)
    await wf.saveRow(row.id)
    expect(wf.activeSession.rows[0].label).toBe('A title typed in')
    await wf.closeSession()
  })
})
