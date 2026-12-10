import { beforeEach, describe, expect, test, vi } from 'vitest'
import { shallowMount } from '@vue/test-utils'
import { createPinia } from 'pinia'
import { createApp } from 'vue'

import Load from '@/views/Load.vue'
import CopyCat from '@/views/CopyCat.vue'
import { useProfileStore } from '@/stores/profile'
import { usePreferenceStore } from '@/stores/preference'
import utilsExport from '@/lib/utils_export'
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
const NEW_001 = 'in01260000001'

// the record they worked on before, posted and still open
const OPEN = { eId: 'e1000000000000', lccn: '2019028142', instanceId: 'http://id.loc.gov/resources/instances/21067591' }

// The 001 of a new record is asked for while the record before it is still open. The log used to file it under
// that one, which looked like a record asking for a new 001 after it was posted.
describe('the event log of a new record is about the new record, not the one that was open', () => {

  let events

  /** One of the two screens */
  function open(screen){
    return shallowMount(screen, { global: { plugins: [pinia], mocks: { $router: { push: () => {} }, $route: { query: {}, params: {} } } } }).vm
  }

  beforeEach(() => {
    vi.restoreAllMocks()
    events = []
    vi.spyOn(utilsNetwork, 'logEvent').mockImplementation(async (username, eventType, opts) => { events.push({ eventType: eventType, opts: opts }); return true })
    vi.spyOn(utilsNetwork, 'getMarva001').mockImplementation(async () => { return NEW_001 })
    vi.spyOn(utilsNetwork, 'searchSavedRecords').mockImplementation(async () => { return [] })
    // a default value whose type is not in the profile would be asked from the network
    vi.spyOn(utilsRDF, 'suggestTypeNetwork').mockImplementation(async () => { return false })
    vi.spyOn(window, 'alert').mockImplementation(() => {})

    // jsdom can not export a record that was loaded, this is the part of the export the log reads
    vi.spyOn(utilsExport, 'buildXML').mockImplementation(async (profile) => {
      if (profile.eId !== OPEN.eId){ return false }
      return { xlmStringBasic: `<record xmlns:lclocal="http://id.loc.gov/ontologies/lclocal/"><lclocal:lccn>${OPEN.lccn}</lclocal:lccn><lclocal:externalid>${OPEN.instanceId}</lclocal:externalid></record>` }
    })
    useProfileStore().activeProfile = { eId: OPEN.eId, rt: {}, rtOrder: [] }
  })

  test('a record made from scratch', async () => {
    let load = open(Load)
    load.urlToLoad = 'new'
    await load.loadUrl(MONOGRAPH)
    await vi.waitFor(() => { expect(events.length).toBe(2) })

    let eId = useProfileStore().activeProfile.eId
    expect(eId).not.toBe(OPEN.eId)
    expect(events[0]).toEqual({ eventType: '001_REQUESTED', opts: { eId: eId, instanceId: NEW_001, metadata: [NEW_001] } })
    expect(events[1]).toMatchObject({ eventType: 'CREATED_RECORD', opts: { eId: eId } })
  })

  test('a record from copycat', async () => {
    vi.spyOn(utilsNetwork, 'addCopyCat').mockImplementation(async () => { return { postLocation: 'http://localhost/resources/instances/' + NEW_001 + '.xml' } })
    vi.spyOn(utilsNetwork, 'fetchBfdbXML').mockImplementation(async () => { return fs.readFileSync('public/test_files/2024456723.xml', 'utf8') })
    let copyCat = open(CopyCat)
    copyCat.selectedWcRecord = { marcXML: '<record><leader>00000nam a2200000 i 4500</leader></record>', marcRaw: { leader: '00000nam a2200000 i 4500', fields: [] }, catalogingInfo: { catalogingLanguage: 'eng' } }
    await copyCat.loadCopyCat(MONOGRAPH)
    await vi.waitFor(() => { expect(events.length).toBe(2) })

    let eId = useProfileStore().activeProfile.eId
    expect(eId).not.toBe(OPEN.eId)
    expect(events[0]).toEqual({ eventType: '001_REQUESTED', opts: { eId: eId, instanceId: NEW_001, metadata: [NEW_001] } })
    expect(events[1]).toMatchObject({ eventType: 'LOAD_FROM_COPYCAT', opts: { eId: eId } })
  })

  test('the other events are still about the open record', async () => {
    await useProfileStore().logEvent('CLICKED_OPEN_LCAP')
    expect(events).toEqual([{ eventType: 'CLICKED_OPEN_LCAP', opts: OPEN }])
  })

})
