import { defineStore } from 'pinia'
import { markRaw } from 'vue'
import { useConfigStore } from './config'
import { usePreferenceStore } from './preference'
import { useProfileStore } from './profile'

import utilsNetwork from '@/lib/utils_network'
import utilsParse from '@/lib/utils_parse'
import utilsExport from '@/lib/utils_export'
import utilsProfile from '@/lib/utils_profile'
import utilsBlankRecord from '@/lib/utils_blank_record'

import workflowStorage, { getLastRow, setLastRow } from '@/lib/workflows/storage'
import { FIELD_SETS_PREFERENCE, selectionOf, sameSelection, resolveSelection, readFieldSets, newFieldSet, upsertFieldSet, placeComponents } from '@/lib/workflows/fieldSets'
import builtinWorkflows, { STANDARD_PLACEMENTS } from '@/lib/workflows/builtin'

// in the per workflow preferences (state.preferences, workflow id -> choices) this entry is not a workflow:
// { keys: [<column width key>] }, the column widths set by hand since columns are fitted to their text
const OWN_COLUMN_WIDTHS = '@column-widths'
import { runEnrichments } from '@/lib/workflows/enrichments'
import { expandComponentColumns, listProfileComponents, sortByProfileOrder, inProfileOrder, findRtId, findComponentPts, recordSummary, typeUriForTemplate, adminMetadataPt, resolveComponentCells, readCellValues, ADMIN_METADATA_COMPONENT_ID, ADMIN_METADATA_TEMPLATE } from '@/lib/workflows/fields'
import { copyPayload, rememberCopy, recallCopy, forgetCopies, incompatible, writeCellNodes, pastedTypeUris } from '@/lib/workflows/clipboard'
import { inspectRecord, recommendCandidate, formatLabel } from '@/lib/workflows/disambiguate'
import { listSourcePorts, parsePortKey, RECORD_ORIGIN } from '@/lib/workflows/graph/ports'
import { readSourceValues, entryText } from '@/lib/workflows/graph/values'
import { runGraph } from '@/lib/workflows/graph/run'
import { CIP_ENRICHMENT_ID, worldcatLookupOn, cipChecklistOn, cipQuery, fetchCipLookup, summarizeCip, scrubForeignData, recordUris, copyCellValue, copyComponentValue, componentIsEmpty, suggestedPtsFor, compareComponent, isAutoReplaced, looksLikeIsbn, applyChecklistRules, hasSeriesStatement, checklistGoverns, resolveLabels, linkedToUnlinked, suggestionsHidden, recordSeriesTitles, isSeriesAlreadyInRecord, impliedColorContent, fillSubjectSources } from '@/lib/workflows/cip'

import short from 'short-uuid'

/**
* A line from the validation service. The message names the component it is about between ** and
* its resource (Work / Instance) between @, the editor's ValidateModal uses those to jump to it
* @param {object} result - {level, message}
* @return {object} - {level, message, component, rt}
*/
function parseValidationMessage(result){
  let message = String(result.message || '')
  let component = null
  let rt = null
  let m = message.match(/\*\*(.*?)\*\*/)
  if (m){ component = m[1]; message = message.replace(m[0], m[1]) }
  let r = message.match(/@(.*?)@/)
  if (r){ rt = r[1]; message = message.replace(r[0], r[1]) }
  // the editor's own form checks tag a message with the field's guid, nothing to do with it here
  message = message.replace(/<<.*?>>/, '').trim()
  return { level: result.level || 'INFO', message: message, component: component, rt: rt }
}

/*
  Workflows keep many records open at once, the profile store only knows about one (activeProfile).

  Each row of a workflow session holds its own record (row.profile) in this store. To reuse
  the profile store's editing functions and the editor's field components, which all
  work on activeProfile, the row being worked on is made the activeProfile ("activating" the row).
  It is the same object, so edits made through the profile store land in the row's record.

  Two things have shared state that can't be used by two records at the same time:
    - parsing a record (utilsParse keeps the XML being parsed), these are run one at a time on loadChain
    - anything that needs a row that is not the active one to be the activeProfile for a moment
      (building its XML, posting it), these are run one at a time on opChain while the grid is locked (busy)
*/
let loadChain = Promise.resolve()
let opChain = Promise.resolve()
let saveTimeout = null

// the physical description: what comes into it from WorldCat implies the Work's color content
const EXTENT_URI = 'http://id.loc.gov/ontologies/bibframe/extent'
// the thesaurus column of a subject line, bf:source on the heading
const SOURCE_KEY = 'http://id.loc.gov/ontologies/bibframe/source'
let listeningToProfileStore = false

// undo / redo: the state of a record before each change, as JSON, newest last. Not persisted, one
// sheet's worth. `baseline` is what each record looked like after its last recorded change (with the
// profile object it was taken from, a reloaded record starts over), the next change pushes it.
const HISTORY_LIMIT = 60
let undoStack = []
let redoStack = []
let baseline = new Map()
// set while a record is being put back, so that change is not recorded as a new one
let restoring = false
// set while several records are changed as one (a column paste), their entries undo together
let historyGroup = null

// record XML already fetched while telling scan matches apart, url -> xml, used once by buildRecordFromUrl
const prefetched = {}

// the "loading from production" warning is shown once a minute at most, not once per record
let warnedAboutProduction = false

/**
* Is this the XML of a record (what fetchBfdbXML gives back when it worked)
*/
function isRecordXml(xml){
  return !!xml && typeof xml === 'string' && xml.indexOf('<rdf:RDF') !== -1
}

/**
* The same record package in the production region, when the url is one of the current (non
* production) region's record store. Null when there is nothing else to try.
* @param {string} url
* @return {string|null}
*/
function productionUrlFor(url){
  let configStore = useConfigStore()
  let current = configStore.returnUrls
  let production = configStore.regionUrls.production
  if (!url || !current.bfdb || !production || !production.bfdb || current.bfdb === production.bfdb){ return null }
  if (!url.startsWith(current.bfdb)){ return null }
  return production.bfdb + url.slice(current.bfdb.length)
}

// how many records are fetched from the network at the same time. Fetching is the slow part of
// loading and is done in parallel, only the parsing has to go one at a time (loadChain)
const MAX_PARALLEL_FETCHES = 5
let fetching = 0
const fetchWaiting = []

/**
* Run a fetch when there is a slot free, at most MAX_PARALLEL_FETCHES at once
* @param {function} fn - returns a promise
* @return {Promise}
*/
function fetchSlot(fn){
  return new Promise((resolve, reject) => {
    let start = async () => {
      fetching++
      try {
        resolve(await fn())
      } catch (e) {
        reject(e)
      } finally {
        fetching--
        if (fetchWaiting.length > 0){ fetchWaiting.shift()() }
      }
    }
    if (fetching < MAX_PARALLEL_FETCHES){ start() } else { fetchWaiting.push(start) }
  })
}

// the most new blank records one "add several" makes, each one takes a record id from the backend
export const MAX_NEW_RECORDS = 50

/**
* Fill in the profile's default values on the record that is the activeProfile now, and wait
* until that is really over. addAllDefaults starts the profile store's (async) setters without
* waiting for them, and each one ends by calling dataChanged: the activeProfile must not be
* swapped back to another record while one is still on its way.
* @param {object} profileStore
* @return {Promise<void>}
*/
async function addDefaultsAndWait(profileStore){
  let pending = []
  // every action the store runs from here on, the ones addAllDefaults starts and the ones those start
  let stop = profileStore.$onAction(({ after, onError }) => {
    pending.push(new Promise((resolve) => { after(resolve); onError(resolve) }))
  }, true)
  try {
    profileStore.addAllDefaults()
    // an action can start another one when it gets going again, wait until nothing new came in
    let waited = 0
    while (waited < pending.length){
      waited = pending.length
      await Promise.all(pending)
    }
  } finally {
    stop()
  }
}

/**
* The scan box has the focus by default, when a cell is selected the keyboard should go to the sheet instead
*/
function leaveTheScanBox(){
  let el = document.activeElement
  if (el && el.closest && el.closest('.wf-bar') && el.blur){ el.blur() }
}

function enqueue(chainName, fn){
  let run
  if (chainName == 'load'){
    run = loadChain.then(fn, fn)
    loadChain = run.catch(() => {})
  } else {
    run = opChain.then(fn, fn)
    opChain = run.catch(() => {})
  }
  return run
}

export const useWorkflowStore = defineStore('workflow', {
  state: () => ({

    // has the saved data been read from storage
    initialized: false,

    // the workflow definitions the user made
    definitions: [],

    // the saved sessions (just the stored data, not the records)
    sessions: [],

    // the session that is open in the grid
    activeSession: null,

    // a throwaway session the graph builder's Test node loads one record into, to show what the graph
    // would do to it (testGraph). Never stored, never shown as a sheet, gone when the test is over
    testSession: null,

    // the id of the row that is currently the profile store's activeProfile
    activeRowId: null,

    // the cell being edited {rowId, guid, key}
    editingCell: null,

    // the cell that is selected (outlined, not open for editing) {rowId, line, col}
    // line is the line of the record, col the position in the sheet counting all of the visible columns
    selectedCell: null,

    // a whole column is selected (its header was clicked) {groupKey, columnKey}, for pasting down the column. Sheet only
    selectedColumn: null,

    // the cell that was copied (ctrl+c) and is shown with the moving outline {rowId, guid, key, text}, see lib/workflows/clipboard.js
    copying: null,

    // a paste onto a selected column waits here for the user to say how {group, column, payload, all, notDone,
    // doneRecords, skipDone, types, newType}: `all` and `notDone` are what it would touch ({populated, empty,
    // skipped, records}) with every record or without the ones marked done, skipDone is the dialog's checkbox
    columnPaste: null,

    // the profile store's dataChanged is not about the record for the moment (the Field Colors modal is open)
    ignoreChanges: false,

    // how much there is to undo / redo, the stacks themselves are module state (see undo)
    historySize: { undo: 0, redo: 0 },

    // when a scan matches more than one record the questions wait here for the user, the first one is shown
    prompts: [],

    // short lived notices shown in the grid
    messages: [],

    // set to a label while something is running that needs the grid to be locked
    busy: null,

    // the result of the last post that failed, shown in a modal
    postError: null,

    // the widths the user dragged columns to, by the kind of column so it is used in every sheet
    columnWidths: {},
    // per workflow choices, workflow id -> { autoFormat: 'print'|'ebook', layout: 'pages' } see storage.js
    preferences: {},

  }),

  getters: {

    /**
    * Is the feature turned on for this user / environment
    * @return {boolean}
    */
    enabled: () => {
      if (usePreferenceStore().featureFlags.includes('workflows')){ return true }
      return useConfigStore().returnUrls.enableWorkflows === true
    },

    /**
    * The built in workflows and the ones the user made
    * @return {array}
    */
    allDefinitions: (state) => {
      return builtinWorkflows.concat(state.definitions)
    },

    activeRow: (state) => {
      if (!state.activeSession){ return null }
      return state.activeSession.rows.filter((r) => { return r.id === state.activeRowId })[0] || null
    },

    /**
    * The components of the open session with the columns each one spreads out into
    * @return {array} - of {component, key, hidden, columns, allColumns}, columns leaves out the
    *   subfields the component has turned off (component.hiddenColumns), allColumns has every one
    */
    columnGroups: (state) => {
      return columnGroupsFor(state.activeSession)
    },

    /**
    * The components of the session's profile that are not in the sheet yet and could be added
    * @return {array} - of components, same shape as the definition's components
    */
    addableComponents: (state) => {
      if (!state.activeSession){ return [] }
      let baseProfile = findBaseProfile(state.activeSession.definition.profileId)
      if (!baseProfile){ return [] }
      let inUse = state.activeSession.definition.components.map((c) => { return c.rt + '|' + c.id })
      return listProfileComponents(baseProfile, useConfigStore().lookupConfig, adminMetadataTemplate()).filter((c) => {
        return !inUse.includes(c.rt + '|' + c.id)
      })
    },

  },

  actions: {

    /**
    * Read the saved workflows and sessions, and start listening for edits made through the profile store
    * @return {void}
    */
    async init(){
      if (!listeningToProfileStore){
        listeningToProfileStore = true
        // every edit the profile store makes ends by calling dataChanged. Detached, otherwise
        // pinia ties the listener to whichever component called init (the workflows list) and
        // drops it when that component is unmounted, that is when the user goes into a sheet
        useProfileStore().$onAction(({ name }) => {
          if (name === 'dataChanged'){
            this.activeRowChanged()
          }
        }, true)
      }
      this.definitions = await workflowStorage.listDefinitions()
      this.sessions = await workflowStorage.listSessions()
      this.columnWidths = await workflowStorage.getColumnWidths()
      this.preferences = await workflowStorage.getPreferences()
      this.initialized = true
    },

    /**
    * Remember the width of a kind of column
    * @param {string} key - the kind of column, component id + column key
    * @param {number|null} width - in pixels, null to go back to the default width
    * @param {boolean} save - store it, false while the column is still being dragged
    * @return {void}
    */
    setColumnWidth(key, width, save = true){
      // which widths were set since the sheet fits its columns to their text, see isOwnColumnWidth
      let entry = this.preferences[OWN_COLUMN_WIDTHS]
      let own = (entry && Array.isArray(entry.keys)) ? entry.keys.filter((k) => { return k !== key }) : []
      if (width === null){
        delete this.columnWidths[key]
      } else {
        this.columnWidths[key] = Math.round(width)
        own.push(key)
      }
      if (own.length > 0){
        this.preferences[OWN_COLUMN_WIDTHS] = { keys: own }
      } else {
        delete this.preferences[OWN_COLUMN_WIDTHS]
      }
      if (save){
        workflowStorage.saveColumnWidths(JSON.parse(JSON.stringify(this.columnWidths)))
        workflowStorage.savePreferences(JSON.parse(JSON.stringify(this.preferences)))
      }
    },

    /**
    * Was the remembered width of this kind of column set by hand since the sheet started fitting its
    * columns to their text (WorkflowGrid.fitColumnsToText)? Such a width is the person's choice and
    * is kept as it is, wider or narrower than the text. A width from before that was set when
    * widening a column was the only way to read a value (or the column was just left as it was):
    * it does not keep the column from being fitted, and is only used when fitting is turned off.
    * @param {string} key - the kind of column, component id + column key
    * @return {boolean}
    */
    isOwnColumnWidth(key){
      let own = this.preferences[OWN_COLUMN_WIDTHS]
      return !!(own && Array.isArray(own.keys) && own.keys.includes(key))
    },

    /**
    * The format (print/ebook) a workflow always takes when a scan matches several records, if one was chosen
    * @param {string} workflowId
    * @return {string|null}
    */
    returnAutoFormat(workflowId){
      let pref = this.preferences[workflowId]
      return (pref && pref.autoFormat) ? pref.autoFormat : null
    },

    /**
    * Remember (or forget, with null) which format a workflow always takes
    * @param {string} workflowId
    * @param {string|null} format - 'print' | 'ebook' | null
    * @return {void}
    */
    setAutoFormat(workflowId, format){
      this.setWorkflowPreference(workflowId, 'autoFormat', format || null)
    },

    /**
    * How the records of a workflow are shown: the spreadsheet, or one record at a time
    * @param {string} workflowId
    * @return {string} - 'sheet' | 'pages'
    */
    returnLayout(workflowId){
      let pref = this.preferences[workflowId]
      return (pref && pref.layout === 'pages') ? 'pages' : 'sheet'
    },

    /**
    * @param {string} workflowId
    * @param {string} layout - 'sheet' | 'pages'
    * @return {void}
    */
    setLayout(workflowId, layout){
      this.setWorkflowPreference(workflowId, 'layout', (layout === 'pages') ? 'pages' : null)
    },

    /**
    * Remember (or forget, with null) one of the per workflow choices
    * @param {string} workflowId
    * @param {string} key
    * @param {*} value - null takes the choice out
    * @return {void}
    */
    setWorkflowPreference(workflowId, key, value){
      if (value !== null){
        this.preferences[workflowId] = Object.assign({}, this.preferences[workflowId], { [key]: value })
      } else if (this.preferences[workflowId]){
        delete this.preferences[workflowId][key]
        if (Object.keys(this.preferences[workflowId]).length == 0){ delete this.preferences[workflowId] }
      }
      workflowStorage.savePreferences(JSON.parse(JSON.stringify(this.preferences)))
    },

    notify(text, type = 'info'){
      let message = { id: short.generate(), text: text, type: type }
      this.messages.push(message)
      window.setTimeout(() => {
        this.messages = this.messages.filter((m) => { return m.id !== message.id })
      }, (type == 'error') ? 12000 : (type == 'warning') ? 8000 : 5000)
    },

    dismissMessage(id){
      this.messages = this.messages.filter((m) => { return m.id !== id })
    },

    // ---------------------------------------------------------------- definitions

    /**
    * The components of a profile that can be used in a workflow
    * @param {string} profileId - the instance rt id of the starting point, lc:RT:bf2:Monograph:Instance
    * @return {array}
    */
    returnProfileComponents(profileId){
      let baseProfile = findBaseProfile(profileId)
      if (!baseProfile){ return [] }
      return listProfileComponents(baseProfile, useConfigStore().lookupConfig, adminMetadataTemplate())
    },

    /**
    * The columns (subfields) a component of a profile spreads out into
    * @param {string} profileId
    * @param {object} component - {rt, id}
    * @return {array} - of {key, kind, label, fieldType}
    */
    returnComponentColumns(profileId, component){
      let baseProfile = findBaseProfile(profileId)
      if (!baseProfile){ return [] }
      let pt = findComponentTemplate(baseProfile, component)
      if (!pt){ return [] }
      return expandComponentColumns(pt, useProfileStore().rtLookup, useConfigStore().lookupConfig)
    },

    /**
    * The cells of a component's template in a profile (fields.resolveComponentCells on the empty
    * template), keyed like its columns: the way to get at a column's structure and propertyPath
    * without a record, for the graph builder's lookups
    * @param {string} profileId
    * @param {object} component - {rt, id}
    * @return {object} - column key -> cell ({kind, fieldType, structure, propertyPath...}), empty when the profile is not loaded
    */
    returnComponentCells(profileId, component){
      let baseProfile = findBaseProfile(profileId)
      if (!baseProfile){ return {} }
      let pt = findComponentTemplate(baseProfile, component)
      if (!pt){ return {} }
      return resolveComponentCells(pt, useProfileStore().rtLookup, useConfigStore().lookupConfig)
    },

    /**
    * Every component of the open sheet's profile with its subfields, for the CSV export: the ones
    * on the sheet first, in the sheet's order, then the rest of the profile
    * @return {array} - of {key, component, allColumns, inSheet, shownColumns}, shownColumns is the
    *   keys of the subfields the sheet shows now (none for a component that is hidden or not on it)
    */
    returnExportGroups(){
      let session = this.activeSession
      if (!session){ return [] }
      let groups = this.columnGroups.map((g) => {
        return { key: g.key, component: g.component, allColumns: g.allColumns, inSheet: true, shownColumns: g.hidden ? [] : g.columns.map((c) => { return c.key }) }
      })
      for (let component of this.addableComponents){
        let allColumns = this.returnComponentColumns(session.definition.profileId, component)
        if (allColumns.length == 0){ continue }
        groups.push({ key: component.rt + '|' + component.id, component: component, allColumns: allColumns, inSheet: false, shownColumns: [] })
      }
      return groups
    },

    /**
    * Match the components of a definition up to the profile, drops the ones the profile doesn't have
    * @param {object} definition
    * @return {object|null} - a copy of the definition ready to use, null if the profile is not loaded
    */
    resolveDefinition(definition){
      let available = this.returnProfileComponents(definition.profileId)
      if (available.length == 0){ return null }
      let resolved = JSON.parse(JSON.stringify(definition))
      resolved.components = []
      for (let c of definition.components){
        let match = available.filter((a) => { return a.rt === c.rt && a.id === c.id })[0]
        if (match){
          resolved.components.push(Object.assign({}, match, { hiddenColumns: c.hiddenColumns || [] }))
        } else {
          console.warn('Workflows: the profile', definition.profileId, 'has no component', c.rt, c.id)
        }
      }
      return resolved
    },

    async saveDefinition(definition){
      let toSave = JSON.parse(JSON.stringify(definition))
      if (!toSave.id){
        toSave.id = 'wf-' + short.generate()
        toSave.created = Date.now()
      }
      toSave.builtin = false
      toSave.updated = Date.now()
      await workflowStorage.saveDefinition(toSave)
      this.definitions = await workflowStorage.listDefinitions()
      return toSave
    },

    async deleteDefinition(id){
      await workflowStorage.deleteDefinition(id)
      this.definitions = await workflowStorage.listDefinitions()
    },

    // ---------------------------------------------------------------- sessions

    /**
    * Make a new blank session from a workflow
    * @param {string} definitionId
    * @param {string|null} name - what to call the sheet, the workflow's name when not given
    * @return {string|null} - the id of the new session
    */
    async startSession(definitionId, name = null){
      let definition = this.allDefinitions.filter((d) => { return d.id === definitionId })[0]
      if (!definition){ return null }
      let resolved = this.resolveDefinition(definition)
      if (!resolved){
        alert('The profile this workflow uses (' + definition.profileId + ') is not available.')
        return null
      }
      name = (typeof name === 'string') ? name.trim() : ''
      let session = {
        id: 'ws-' + short.generate(),
        workflowId: definition.id,
        name: name || definition.name,
        created: Date.now(),
        updated: Date.now(),
        definition: resolved,
        hiddenComponents: [],
        dropped: [],
        rows: [],
      }
      // the fields the person last had on a sheet of this workflow, once they have changed them
      this.applyRememberedFields(session)
      // with the fields a built-in workflow has gained since in their place
      this.placeStandardFields(session)
      await workflowStorage.saveSession(session)
      this.sessions = await workflowStorage.listSessions()
      return session.id
    },

    /**
    * Open a saved session in the grid and load its records back in
    * @param {string} sessionId
    * @return {boolean} - false if there is no session with that id
    */
    async openSession(sessionId){
      await this.closeSession()
      let stored = await workflowStorage.getSession(sessionId)
      if (!stored){ return false }

      this.activeSession = {
        id: stored.id,
        workflowId: stored.workflowId,
        name: stored.name,
        created: stored.created,
        definition: stored.definition,
        hiddenComponents: stored.hiddenComponents || [],
        dropped: stored.dropped || [],
        rows: (stored.rows || []).map((r) => {
          return Object.assign(newRow(r.scanned), r, { status: 'loading', profile: null })
        }),
      }
      // every sheet of a workflow shows the fields the person last had on one of them
      this.applyRememberedFields(this.activeSession)
      // with the fields a built-in workflow has gained since in their place
      this.placeStandardFields(this.activeSession)
      // pick up where this sheet was left off in this browser: the keyboard goes to that record once
      // it is in (markReady), until then the first record to come in does not take it
      let lastRow = getLastRow(stored.id)
      this.activeSession.resumeRowId = (lastRow && this.activeSession.rows.some((r) => { return r.id === lastRow })) ? lastRow : null

      for (let row of this.activeSession.rows){
        this.loadRow(row.id)
      }
      return true
    },

    /**
    * Leaving the grid, save anything pending and let go of the records
    * @return {void}
    */
    async closeSession(){
      if (!this.activeSession){ return }
      window.clearTimeout(saveTimeout)
      let row = this.activeRow
      if (row && row.dirty){
        await this.saveRow(row.id)
      }
      await this.persistSession()
      this.editingCell = null
      this.selectedCell = null
      this.selectedColumn = null
      this.copying = null
      this.columnPaste = null
      undoStack = []
      redoStack = []
      baseline = new Map()
      this.historySize = { undo: 0, redo: 0 }
      this.activeRowId = null
      this.activeSession = null
      this.prompts = []
      useProfileStore().prepareForNewRecord()
    },

    async deleteSession(sessionId){
      await workflowStorage.deleteSession(sessionId)
      this.sessions = await workflowStorage.listSessions()
    },

    /**
    * Give a session (sheet) another name, whether it is the open one or one in the list
    * @param {string} sessionId
    * @param {string} name
    * @return {boolean} - did it change
    */
    async renameSession(sessionId, name){
      name = (typeof name === 'string') ? name.trim() : ''
      if (name === ''){ return false }
      if (this.activeSession && this.activeSession.id === sessionId){
        if (this.activeSession.name === name){ return false }
        this.activeSession.name = name
        await this.persistSession()
        return true
      }
      let stored = await workflowStorage.getSession(sessionId)
      if (!stored || stored.name === name){ return false }
      stored.name = name
      stored.updated = Date.now()
      await workflowStorage.saveSession(stored)
      this.sessions = await workflowStorage.listSessions()
      return true
    },

    /**
    * Store the open session, only the pointers to the records are stored not the records
    * @return {void}
    */
    async persistSession(){
      let s = this.activeSession
      if (!s){ return }
      await workflowStorage.saveSession({
        id: s.id,
        workflowId: s.workflowId,
        name: s.name,
        created: s.created,
        updated: Date.now(),
        definition: JSON.parse(JSON.stringify(s.definition)),
        hiddenComponents: JSON.parse(JSON.stringify(s.hiddenComponents)),
        dropped: JSON.parse(JSON.stringify(s.dropped || [])),
        // a new blank record has no source, it is kept once it has its ids (the record itself is saved to the backend)
        rows: s.rows.filter((r) => { return r.sourceUrl || (r.newRecord && r.eId) }).map((r) => {
          return { id: r.id, eId: r.eId, sourceUrl: r.sourceUrl, scanned: r.scanned, label: r.label, lccn: r.lccn, done: r.done, posted: r.posted, saved: r.saved, skipGraph: !!r.skipGraph, newRecord: !!r.newRecord, marva001: r.marva001 || null }
        }),
      })
      this.sessions = await workflowStorage.listSessions()
    },

    toggleComponent(key){
      let s = this.activeSession
      if (!s){ return }
      if (s.hiddenComponents.includes(key)){
        s.hiddenComponents = s.hiddenComponents.filter((k) => { return k !== key })
      } else {
        // don't leave an editor open in a column that is going away
        this.editingCell = null
        s.hiddenComponents.push(key)
      }
      this.persistSession()
      this.rememberFields()
    },

    /**
    * Change the type of a blank node nested inside a component (the Person/Corporate... of a
    * contribution's agent). The editor's changeRefTemplate only switches the top level of a
    * component, so this sets the @type on the node the cell's propertyPath leads to, which is
    * what the cells (and the export) read. Like the editor, a link to an authority (@id) is
    * dropped since it was to a thing of the old type.
    * @param {string} rowId
    * @param {object} cell - a type cell from resolveComponentCells
    * @param {object} template - the template picked, from rtLookup
    * @return {boolean} - false if it could not be done
    */
    async setNestedType(rowId, cell, template){
      if (!(await this.activateRow(rowId))){ return false }
      let profileStore = useProfileStore()
      let pt = utilsProfile.returnPt(profileStore.activeProfile, cell.guid)
      if (!pt){ return false }

      // walk (and build if needed) the blank nodes down to the one this type belongs to
      let node = pt.userValue
      for (let step of cell.propertyPath){
        if (!Array.isArray(node[step.propertyURI]) || node[step.propertyURI].length == 0){
          node[step.propertyURI] = [{ '@guid': short.generate() }]
        }
        node = node[step.propertyURI][0]
      }
      let type = typeUriForTemplate(template)
      if (node['@type'] === type){ return true }
      node['@type'] = type
      delete node['@id']
      profileStore.dataChanged()
      return true
    },

    /**
    * Move a component (its group of columns) to another place in the sheet
    * @param {string} groupKey - rt|component id of the one being moved
    * @param {string|null} beforeKey - the component to put it in front of, null for the end
    * @return {void}
    */
    moveComponent(groupKey, beforeKey){
      let s = this.activeSession
      if (!s || groupKey === beforeKey){ return }
      let components = s.definition.components
      let idx = components.findIndex((c) => { return c.rt + '|' + c.id === groupKey })
      if (idx < 0){ return }
      let item = components.splice(idx, 1)[0]
      let to = beforeKey ? components.findIndex((c) => { return c.rt + '|' + c.id === beforeKey }) : -1
      if (to < 0){
        components.push(item)
      } else {
        components.splice(to, 0, item)
      }
      // the selection is by column position, it would land on a different column now
      this.selectedCell = null
      this.editingCell = null
      this.persistSession()
      this.rememberFields()
    },

    /**
    * Show or hide one subfield (column) of a component in the sheet
    * @param {string} groupKey - rt|component id
    * @param {string} columnKey
    * @return {void}
    */
    toggleColumn(groupKey, columnKey){
      let s = this.activeSession
      if (!s){ return }
      let component = s.definition.components.filter((c) => { return c.rt + '|' + c.id === groupKey })[0]
      if (!component){ return }
      if (!component.hiddenColumns){ component.hiddenColumns = [] }
      if (component.hiddenColumns.includes(columnKey)){
        component.hiddenColumns = component.hiddenColumns.filter((k) => { return k !== columnKey })
      } else {
        this.editingCell = null
        component.hiddenColumns.push(columnKey)
      }
      this.persistSession()
      this.rememberFields()
    },

    /**
    * Add a component of the profile to the sheet, it goes on the end. This only changes the
    * open session, the workflow it was started from is left as it is.
    * @param {object} component - one of addableComponents
    * @return {void}
    */
    addComponent(component){
      let s = this.activeSession
      if (!s){ return }
      let key = component.rt + '|' + component.id
      if (!s.definition.components.some((c) => { return c.rt + '|' + c.id === key })){
        s.definition.components.push(JSON.parse(JSON.stringify(component)))
      }
      s.hiddenComponents = s.hiddenComponents.filter((k) => { return k !== key })
      this.persistSession()
      this.rememberFields()
    },

    /**
    * Add several components of the profile to the sheet at once, on the end in the order given
    * @param {array} components - from addableComponents
    * @return {void}
    */
    addComponents(components){
      let s = this.activeSession
      if (!s){ return }
      for (let component of (components || [])){
        let key = component.rt + '|' + component.id
        if (!s.definition.components.some((c) => { return c.rt + '|' + c.id === key })){
          s.definition.components.push(JSON.parse(JSON.stringify(component)))
        }
        s.hiddenComponents = s.hiddenComponents.filter((k) => { return k !== key })
      }
      this.persistSession()
      this.rememberFields()
    },

    /**
    * Show or hide every component of the sheet at once (the Fields menu's Select all / Deselect all)
    * @param {boolean} shown
    * @return {void}
    */
    setAllComponentsShown(shown){
      let s = this.activeSession
      if (!s){ return }
      if (shown){
        s.hiddenComponents = []
      } else {
        s.hiddenComponents = s.definition.components.map((c) => { return c.rt + '|' + c.id })
      }
      // the selection is by column position
      this.selectedCell = null
      this.editingCell = null
      this.selectedColumn = null
      this.persistSession()
      this.rememberFields()
    },

    /**
    * Are the sheet's components in the order the profile has them
    * @return {boolean}
    */
    returnInProfileOrder(){
      let s = this.activeSession
      if (!s){ return true }
      return inProfileOrder(s.definition.components, this.returnProfileComponents(s.definition.profileId))
    },

    /**
    * Put the sheet's components (its columns) in the order they come in the profile
    * @return {void}
    */
    orderComponentsByProfile(){
      let s = this.activeSession
      if (!s){ return }
      let available = this.returnProfileComponents(s.definition.profileId)
      if (available.length == 0){ return }
      s.definition.components = sortByProfileOrder(s.definition.components, available)
      // the selection is by column position
      this.selectedCell = null
      this.editingCell = null
      this.selectedColumn = null
      this.persistSession()
      this.rememberFields()
    },

    // ---------------------------------------------------------------- field sets (lib/workflows/fieldSets.js)

    /**
    * What the preference holds: the named sets and the current selection per workflow
    * @return {object} - {sets, current}
    */
    returnFieldSetData(){
      return readFieldSets(usePreferenceStore().returnValue(FIELD_SETS_PREFERENCE))
    },

    /**
    * Write the preference. The preference store's setValue calls the profile store's dataChanged,
    * which the sheet takes for an edit of the active record: not this time
    * @param {object} data - {sets, current}
    */
    writeFieldSetData(data){
      let was = this.ignoreChanges
      this.ignoreChanges = true
      try {
        usePreferenceStore().setValue(FIELD_SETS_PREFERENCE, JSON.parse(JSON.stringify(data)))
      } finally {
        this.ignoreChanges = was
      }
    },

    /**
    * The named sets for the open sheet's profile
    * @return {array} - of sets
    */
    returnFieldSets(){
      let s = this.activeSession
      if (!s){ return [] }
      return this.returnFieldSetData().sets.filter((set) => { return set.profileId === s.definition.profileId })
    },

    /**
    * The set the sheet shows now, if its fields are exactly one of the saved sets
    * @return {string|null} - the set's id
    */
    returnActiveFieldSetId(){
      let s = this.activeSession
      if (!s){ return null }
      let current = selectionOf(s)
      let match = this.returnFieldSets().filter((set) => { return sameSelection(set, current) })[0]
      return match ? match.id : null
    },

    /**
    * Keep the fields the open sheet shows as the ones a sheet of this workflow opens with
    * @return {void}
    */
    rememberFields(){
      let s = this.activeSession
      if (!s || s.test || !s.workflowId){ return }
      let data = this.returnFieldSetData()
      let selection = selectionOf(s)
      if (sameSelection(data.current[s.workflowId], selection)){ return }
      data.current = Object.assign({}, data.current, { [s.workflowId]: selection })
      // the sheet these come from has the workflow's standard fields in place already (placeStandardFields
      // ran when it was opened), where they are from here on is the person's doing
      if (STANDARD_PLACEMENTS[s.workflowId]){
        data.standard = Object.assign({}, data.standard, { [s.workflowId]: STANDARD_PLACEMENTS[s.workflowId].version })
      }
      this.writeFieldSetData(data)
    },

    /**
    * A built-in workflow can give fields a set place (builtin.STANDARD_PLACEMENTS: color content
    * after illustrative content on a CIP sheet). The workflow's own list has them there, but a
    * sheet opens with the fields the person last had, and an older sheet has the list as it was.
    *  - remembered fields that have not had this version of the placements: the fields are put in,
    *    or moved to their place (color content was put on the end of the sheet before), and that
    *    is remembered. This happens once, after it where the field is stays the person's choice
    *  - no remembered fields (the person never changed them): the sheet has the workflow's list,
    *    only what is missing from an older sheet's copy of it is put in
    * @param {object} session
    * @return {boolean} - did the session's fields change
    */
    placeStandardFields(session){
      if (!session || session.test || !session.workflowId || !session.definition){ return false }
      let standard = STANDARD_PLACEMENTS[session.workflowId]
      if (!standard){ return false }
      let data = this.returnFieldSetData()
      let remembered = data.current[session.workflowId]
      let behind = !!remembered && (data.standard[session.workflowId] || 0) < standard.version
      // remembered and up to date: nothing to do, the fields are as the person has them
      if (remembered && !behind){ return false }
      let available = this.returnProfileComponents(session.definition.profileId)
      // the profile is not there to take a missing field from, leave it for the next time the sheet is opened
      if (available.length == 0){ return false }
      let placed = placeComponents(session.definition.components, standard.place, available, behind)
      if (placed){ session.definition.components = placed }
      if (behind){
        data.current = Object.assign({}, data.current, { [session.workflowId]: selectionOf(session) })
        data.standard = Object.assign({}, data.standard, { [session.workflowId]: standard.version })
        this.writeFieldSetData(data)
      }
      return !!placed
    },

    /**
    * Put the remembered fields of a session's workflow on it, if there are any (rememberFields)
    * @param {object} session
    * @return {boolean} - did the session change
    */
    applyRememberedFields(session){
      if (!session || session.test || !session.workflowId){ return false }
      let remembered = this.returnFieldSetData().current[session.workflowId]
      if (!remembered){ return false }
      return this.applySelection(session, remembered)
    },

    /**
    * Make a session show a selection of fields: its components (order, subfields) and which are
    * unchecked. Components the profile does not have are left out
    * @param {object} session
    * @param {object} selection - {components, hidden}
    * @return {boolean} - did the session change
    */
    applySelection(session, selection){
      if (!session || sameSelection(selectionOf(session), selection)){ return false }
      let resolved = resolveSelection(selection, this.returnProfileComponents(session.definition.profileId))
      if (!resolved){ return false }
      session.definition.components = resolved.components
      session.hiddenComponents = resolved.hidden
      return true
    },

    /**
    * Switch the open sheet to a saved field set
    * @param {string} setId
    * @return {boolean}
    */
    applyFieldSet(setId){
      let s = this.activeSession
      let set = this.returnFieldSets().filter((x) => { return x.id === setId })[0]
      if (!s || !set){ return false }
      if (!this.applySelection(s, set)){ return false }
      // the selection is by column position
      this.selectedCell = null
      this.editingCell = null
      this.selectedColumn = null
      this.persistSession()
      this.rememberFields()
      return true
    },

    /**
    * Save the fields the open sheet shows as a named set, in place of a set of the same name
    * @param {string} name
    * @return {object|null} - the set
    */
    saveFieldSet(name){
      let s = this.activeSession
      name = (typeof name === 'string') ? name.trim() : ''
      if (!s || name === ''){ return null }
      let data = this.returnFieldSetData()
      let set = newFieldSet(name, s.definition.profileId, selectionOf(s))
      data.sets = upsertFieldSet(data.sets, set)
      this.writeFieldSetData(data)
      return data.sets.filter((x) => { return x.name.trim().toLowerCase() === name.toLowerCase() && x.profileId === set.profileId })[0] || set
    },

    /**
    * Forget a saved field set, the sheets that used it keep their fields
    * @param {string} setId
    */
    deleteFieldSet(setId){
      let data = this.returnFieldSetData()
      if (!data.sets.some((x) => { return x.id === setId })){ return }
      data.sets = data.sets.filter((x) => { return x.id !== setId })
      this.writeFieldSetData(data)
    },

    returnRow(rowId){
      let session = this.sessionFor(rowId)
      if (!session){ return null }
      return session.rows.filter((r) => { return r.id === rowId })[0] || null
    },

    /**
    * The session a row is in: the open sheet, or the builder's test session
    * @param {string} rowId
    * @return {object|null}
    */
    sessionFor(rowId){
      for (let session of [this.activeSession, this.testSession]){
        if (session && session.rows.some((r) => { return r.id === rowId })){ return session }
      }
      return null
    },

    /**
    * Is the session still the one open (or the test still running): the loading steps check this after
    * every wait, the user may have closed the sheet meanwhile
    */
    sessionAlive(session){
      return !!session && (session === this.activeSession || session === this.testSession)
    },

    isTestRow(row){
      return !!(row && this.testSession && this.testSession.rows.some((r) => { return r.id === row.id }))
    },

    // ---------------------------------------------------------------- getting records in

    /**
    * Something was scanned (or typed), find the record and add it to the session
    * @param {string} value - a LCCN, ISBN, barcode, FOLIO UUID or the URL to a record
    * @param {boolean} quiet - part of a pasted list: don't move the keyboard to the record when it arrives
    * @param {object} session - the session to add it to, the open sheet unless the builder is testing (testGraph)
    * @return {Promise<boolean>} - did a record get added
    */
    async scan(value, quiet = false, session = null){
      value = (value || '').trim()
      session = session || this.activeSession
      if (value == '' || !session){ return false }
      let test = !!session.test

      let row = newRow(value)
      row.status = 'searching'
      session.rows.push(row)
      // work with the reactive one from here on
      row = this.returnRow(row.id)

      let sourceUrl = null
      let label = null

      if (value.startsWith('http://') || value.startsWith('https://') || value.startsWith('/')){
        sourceUrl = value
      } else {
        let results = await utilsNetwork.searchInstanceByLCCN(value)
        results = (results || []).filter((r) => { return r && typeof r === 'object' && r.bfdbPackageURL })

        if (results.length == 0){
          if (test){
            // the test node reads the row's error
            row.status = 'error'
            row.error = 'No record found for "' + value + '"'
            return false
          }
          this.removeRow(row.id)
          this.notify('No record found for "' + value + '"', 'error')
          return false
        }

        let pick = results[0]
        if (results.length > 1){
          // more than one record, usually the print book and its ebook: look in the records to
          // tell them apart, then ask the user which one with the likely one pointed out
          row.status = 'checking'
          let advice = await this.inspectCandidates(results, value)
          if (!this.sessionAlive(session) || !this.returnRow(row.id)){ return false }

          // the user said to always take one format for this workflow, if exactly one record is that format take it
          let autoFormat = this.returnAutoFormat(session.workflowId)
          let automatic = autoFormat ? results.filter((c) => { return c.format === autoFormat }) : []
          if (looksLikeIsbn(value) && advice.certain){
            // an ISBN scanned off the book: the one record that lists it as its own (not canceled)
            // identifier is the book, the others are its other formats. Nothing to ask.
            pick = advice.recommended
            this.notify('Took the ' + formatLabel(pick.format) + ' record for "' + value + '": ' + advice.reason, 'info')
          } else if (automatic.length == 1){
            pick = automatic[0]
            this.notify('Took the ' + autoFormat + ' record for "' + value + '", as always for this workflow', 'info')
          } else if (test){
            // nobody to ask in the builder: the likely one, and the test says so
            pick = advice.recommended || results[0]
            row.pickReason = 'The identifier matched ' + results.length + ' records, took the ' + formatLabel(pick.format) + ' record' + (advice.reason ? ': ' + advice.reason : '')
          } else {
            row.status = 'choosing'
            pick = await new Promise((resolve) => {
              this.prompts.push({ id: row.id, scanned: value, candidates: results, reason: advice.reason, resolve: resolve })
            })
            this.prompts = this.prompts.filter((p) => { return p.id !== row.id })
            if (!pick){
              this.removeRow(row.id)
              return false
            }
          }
        }

        console.info("pick: ", pick)

        sourceUrl = pick.bfdbPackageURL
        label = pick.label
        // the record was already fetched to look at it, no need to fetch it again
        if (pick.xml){ prefetched[sourceUrl] = pick.xml }
        // same as the load screen, the user can default to continue editing the BF instead of reconverting from MARC
        if (usePreferenceStore().returnValue('--b-general-default-load-tupe')){
          sourceUrl = sourceUrl.replace('convertedit-pkg', 'editor-pkg')
        }
      }

      // they closed the session while it was searching
      if (!this.sessionAlive(session) || !this.returnRow(row.id)){ return false }

      let existing = session.rows.filter((r) => { return r.id !== row.id && r.sourceUrl === sourceUrl })[0]
      if (existing){
        this.removeRow(row.id)
        this.notify('"' + value + '" is already in this workflow', 'info')
        existing.flash = true
        window.setTimeout(() => { existing.flash = false }, 2000)
        return false
      }

      row.sourceUrl = sourceUrl
      row.label = label
      row.status = 'loading'
      await this.loadRow(row.id)
      if (!test){ this.persistSession() }
      // on the sheet the keyboard goes to the record that just came in. In the single record layout
      // the page stays on the record being worked, the new one just goes on the end of the list
      // (the first record of an empty sheet is still shown, markReady)
      row = this.returnRow(row.id)
      let pages = this.returnLayout(session.workflowId) === 'pages'
      if (!quiet && !pages && row && row.status === 'ready' && this.activeSession === session && !this.editingCell){
        this.selectCell(row.id, 0, 0)
        leaveTheScanBox()
      }
      return !!(row && row.status === 'ready')
    },

    /**
    * A list of identifiers was pasted into the scan box: look each one up and add it, in the
    * order given. Repeats in the list are dropped first. A few run at once, the records keep
    * the list's order because each one's row is made the moment its search starts.
    * @param {string[]} values
    * @return {Promise<void>}
    */
    async scanMany(values){
      let seen = {}
      values = (values || []).map((v) => { return (v || '').trim() }).filter((v) => {
        if (v == '' || seen[v]){ return false }
        seen[v] = true
        return true
      })
      if (values.length == 0 || !this.activeSession){ return }
      let session = this.activeSession
      let dropped = (arguments[0] || []).length - values.length
      this.notify('Looking up ' + values.length + ' identifiers' + (dropped > 0 ? ' (' + dropped + ' repeated in the list)' : ''), 'info')

      let added = 0
      let next = 0
      const AT_ONCE = 4
      let worker = async () => {
        while (next < values.length && this.activeSession === session){
          let value = values[next++]
          try {
            if (await this.scan(value, true)){ added++ }
          } catch (e) {
            console.warn('Workflows: could not add', value, e)
          }
        }
      }
      await Promise.all(Array.from({ length: Math.min(AT_ONCE, values.length) }, worker))
      if (this.activeSession !== session){ return }
      this.notify('Added ' + added + ' of ' + values.length + ' records', added == values.length ? 'success' : 'info')
    },

    /**
    * A scan matched more than one record. Fetch each one and look at how it lists the scanned
    * identifier: the print book's record has the ebook's ISBN as canceled and the other way round,
    * so usually only one of them really is the scanned thing.
    * @param {array} candidates - the search results, each gets .inspection .format .scannedStatus .recommended (.xml) set on it
    * @param {string} scanned
    * @return {object} - { recommended, reason } see recommendCandidate
    */
    async inspectCandidates(candidates, scanned){
      await Promise.all(candidates.map(async (c) => {
        try {
          let xml = await this.fetchRecordXml(c.bfdbPackageURL)
          c.xml = xml
          c.inspection = inspectRecord(xml, c.idURL || c.bfdbURL)
        } catch (e) {
          console.warn('Workflows: could not look at', c.bfdbPackageURL, e)
          c.inspection = null
        }
      }))
      return recommendCandidate(candidates, scanned)
    },

    /**
    * Answer the "which record" question for a scan that matched more than one
    * @param {object|null} candidate - the search result picked, or null to skip the scan
    * @param {boolean} always - from now on take this candidate's format (print/ebook) for this workflow without asking
    * @return {void}
    */
    answerPrompt(candidate, always = false){
      if (this.prompts.length == 0){ return }
      if (always && candidate && this.activeSession){
        if (candidate.format && candidate.format !== 'unknown'){
          this.setAutoFormat(this.activeSession.workflowId, candidate.format)
          this.notify('The ' + candidate.format + ' record will be taken from now on in this workflow, that can be turned off under Options', 'info')
        } else {
          this.notify('Could not tell what format this record is, so it can not be chosen automatically', 'error')
        }
      }
      this.prompts[0].resolve(candidate)
    },

    /**
    * Get the record for a row, from the Marva backend if the row was saved there otherwise from its source
    * @param {string} rowId
    * @return {void}
    */
    async loadRow(rowId){
      let session = this.sessionFor(rowId)
      let row = this.returnRow(rowId)
      if (!row){ return }
      // a new blank record that was taken off the sheet before it was made has nothing to load
      if (row.newRecord && !row.eId){
        row.status = 'error'
        row.error = 'This new record was never made, add another one from the Actions menu'
        return
      }
      row.status = 'loading'
      row.error = null

      // 1. fetch, several rows at a time. From the Marva backend if the row was saved there, otherwise the source
      let savedXml = null
      let sourceXml = null
      try {
        await fetchSlot(async () => {
          if (row.saved && row.eId){
            try {
              savedXml = await utilsNetwork.loadSavedRecord(row.eId)
              if (!savedXml || typeof savedXml !== 'string' || savedXml.indexOf('<rdf:RDF') === -1){ savedXml = null }
            } catch (e) {
              savedXml = null
            }
            if (!savedXml){ console.warn('Workflows: could not fetch the saved record', row.eId, 'going back to the source') }
          }
          if (!savedXml && row.newRecord){
            // a new blank record has no source to go back to. Saved but not to be had now: say so, making
            // it over would overwrite the saved one with an empty record at the next save. Never saved
            // (the test environment, or the save failed): it is made again below with the ids it was given
            if (row.saved){ throw new Error('Could not get the saved record ' + row.eId + ' from the Marva backend') }
          } else if (!savedXml){
            sourceXml = await this.fetchRecordXml(row.sourceUrl)
          }
        })
      } catch (e) {
        row = this.returnRow(rowId)
        if (row){
          row.status = 'error'
          row.error = (e && e.message) ? e.message : String(e)
        }
        return
      }

      // 2. parse, one record at a time (the parser keeps global state)
      let parsed = await enqueue('load', async () => {
        row = this.returnRow(rowId)
        // it might be gone by the time its turn in line comes up
        if (!row || !this.sessionAlive(session)){ return }
        try {
          let profile = null
          if (savedXml){
            try {
              profile = await utilsProfile.loadRecordFromBackend(row.eId, savedXml)
            } catch (e) {
              console.warn('Workflows: could not load the saved record', row.eId, 'going back to the source', e)
            }
          }
          let madeNew = false
          if (!profile && row.newRecord){
            if (savedXml){ throw new Error('Could not read the saved record ' + row.eId) }
            profile = this.buildNewRecord(session.definition.profileId, row.marva001, row.eId)
            madeNew = true
          }
          if (!profile){
            if (!sourceXml){ sourceXml = await this.fetchRecordXml(row.sourceUrl) }
            profile = await this.buildRecordFromXml(sourceXml, session.definition.profileId, row.eId, row.sourceUrl)
          }
          row = this.returnRow(rowId)
          if (!row || !this.sessionAlive(session)){ return }

          row.eId = profile.eId
          row.profile = profile
          if (madeNew){
            // the profile's default values, the last step of making a blank record. They go in through
            // the profile store, so with this record as the activeProfile for the moment
            await this.withRow(row.id, async () => { await addDefaultsAndWait(useProfileStore()) }, 'Making a new record...')
            row = this.returnRow(rowId)
            if (!row || !this.sessionAlive(session)){ return }
          }
          // read it back through the store so we are working with the reactive version of the record
          let summary = recordSummary(row.profile)
          if (summary.title){ row.label = summary.title }
          row.lccn = summary.lccn
          if (profile.status == 'published'){ row.posted = true }
          // a workflow with a graph holds the record back until the graph has run on it (it may drop it)
          let hasGraph = !row.skipGraph && !!(session.definition.graph && session.definition.graph.editor)
          if (!hasGraph){ this.markReady(row, session) }

          if ((session.definition.enrichments || []).length > 0){
            let changed = await this.withRow(row.id, async () => {
              return await runEnrichments(session.definition.enrichments, row.profile, { row: row, definition: session.definition })
            })
            if (changed){ row.dirty = true }
            // on a CIP sheet the checklist's fixed expectations are set right away
            await this.autoApplyChecklist(row.id)
            // and a heading that says its thesaurus by its URI alone gets it on the record
            this.autoFillSubjectSources(row.id)
            // the suggestions come in on their own, the row is usable meanwhile (with a graph they are waited for, below)
            if (!hasGraph){ this.enrichRow(row.id) }
          }
          // the graph's turn comes once this parse job is over: it waits for the WorldCat lookup, whose parse goes through this same queue
          return hasGraph ? 'graph' : 'ready'
        } catch (e) {
          console.error('Workflows: could not load', row.sourceUrl, e)
          row = this.returnRow(rowId)
          if (row){
            row.status = 'error'
            row.error = (e && e.message) ? e.message : String(e)
          }
        }
      })
      if (parsed === 'graph'){ await this.runGraphAfterLoad(rowId, session) }
    },

    /**
    * The rest of loading a record on a workflow with a graph: the WorldCat lookup (the graph may read its
    * fields), then the graph, then the record goes on the sheet unless the graph dropped it. This runs
    * outside the parse queue: the lookup's own parse goes through that queue and would wait forever otherwise.
    * @param {string} rowId
    * @param {object} session
    */
    async runGraphAfterLoad(rowId, session){
      try {
        if (worldcatLookupOn(session.definition.enrichments)){
          await this.enrichRow(rowId)
        }
        let row = this.returnRow(rowId)
        if (!row || !this.sessionAlive(session)){ return }
        let outcome = await this.runGraphOnRow(rowId)
        row = this.returnRow(rowId)
        if (!row || (outcome && outcome.dropped)){ return }
        this.markReady(row, session)
      } catch (e) {
        console.error('Workflows: the workflow could not be run on the record', e)
        let row = this.returnRow(rowId)
        if (row){
          row.status = 'error'
          row.error = (e && e.message) ? e.message : String(e)
        }
      }
    },

    /**
    * Fetch a record's XML (or take the copy fetched earlier while telling scan matches apart).
    * Most records are not in the staging region, so when the staging copy can not be had the
    * production region is tried, with a warning that says so.
    * @param {string} url - the url to the record XML
    * @return {string} - the xml
    */
    async fetchRecordXml(url){
      let xml = prefetched[url]
      delete prefetched[url]
      if (!xml){
        xml = await utilsNetwork.fetchBfdbXML(url)
      }
      if (!isRecordXml(xml)){
        let fallback = productionUrlFor(url)
        if (fallback){
          xml = await utilsNetwork.fetchBfdbXML(fallback)
          if (isRecordXml(xml)){
            if (!warnedAboutProduction){
              warnedAboutProduction = true
              window.setTimeout(() => { warnedAboutProduction = false }, 60000)
              this.notify('Not in the staging region, loading the record data from the PRODUCTION region instead', 'warning')
            }
            console.info('Workflows: ' + url + ' was not available, using ' + fallback)
            return xml
          }
        }
        throw new Error('Could not retrieve the record from ' + url)
      }
      return xml
    },

    /**
    * Fetch a record and parse it into a profile, the same steps the load screen does
    * @param {string} url - the url to the record XML
    * @param {string} profileId - the instance rt id of the profile to use
    * @param {string} eId - reuse this eId instead of making a new one
    * @return {object} - the record
    */
    async buildRecordFromUrl(url, profileId, eId){
      return this.buildRecordFromXml(await this.fetchRecordXml(url), profileId, eId, url)
    },

    /**
    * Parse a record's XML into a profile. Must not run for two records at once (the parser keeps
    * global state), loadRow runs it on the load queue
    * @param {string} xml - the record XML
    * @param {string} profileId - the instance rt id of the profile to use
    * @param {string} eId - reuse this eId instead of making a new one
    * @param {string} url - where the xml came from, for the record's log
    * @return {object} - the record
    */
    async buildRecordFromXml(xml, profileId, eId, url = null){
      let profileStore = useProfileStore()
      utilsParse.parseXml(xml)

      let baseProfile = findBaseProfile(profileId)
      if (!baseProfile){
        throw new Error('The profile ' + profileId + ' is not available')
      }
      let useProfile = JSON.parse(JSON.stringify(baseProfile))

      // add in the rts for any items the record has
      if (utilsParse.hasItem > 0){
        let useItemRtLabel = profileId.replace(':Instance', ':Item')
        for (let i = 0; i < utilsParse.hasItem; i++){
          for (let pkey in profileStore.profiles){
            for (let rtkey in profileStore.profiles[pkey].rt){
              if (rtkey == useItemRtLabel){
                let useRtLabel = useItemRtLabel + '-' + (i + 1)
                let useItem = JSON.parse(JSON.stringify(profileStore.profiles[pkey].rt[rtkey]))
                for (let ptk in useItem.pt){
                  useItem.pt[ptk]['@guid'] = short.generate()
                }
                useProfile.rtOrder.push(useRtLabel)
                useProfile.rt[useRtLabel] = useItem
              }
            }
          }
        }
      }

      if (!useProfile.log){ useProfile.log = [] }
      useProfile.log.push({ action: 'loadInstance', from: url })
      useProfile.procInfo = "update instance"
      useProfile.eId = (eId) ? eId : 'e' + Date.now().toString()
      useProfile.neweId = true
      useProfile.marvaLocalId = null
      useProfile.user = usePreferenceStore().returnUserNameForSaving
      useProfile.status = 'unposted'

      return await utilsParse.transformRts(useProfile)
    },

    // ---------------------------------------------------------------- new blank records

    /**
    * Build a new blank (origbf) record from a profile, the record the load screen's "Original
    * Bibframe (origbf) Record" templates make (lib/utils_blank_record.js has the whole recipe).
    * Its default values are not in it yet, loadRow adds them. Every component and value gets a
    * @guid of its own: several of these can be on one sheet and the profile store finds things by @guid.
    * @param {string} profileId - the instance rt id of the profile to use
    * @param {string} marva001 - the record id the backend gave for it
    * @param {string|null} eId - reuse this eId instead of making a new one
    * @return {object} - the record
    */
    buildNewRecord(profileId, marva001, eId = null){
      let profile = utilsBlankRecord.build(profileId, marva001, { eId: eId, uniqueGuids: true })
      if (!profile){
        throw new Error('The profile ' + profileId + ' is not available')
      }
      return profile
    },

    /**
    * The Actions menu's "Add origbf new record": put new blank (origbf) records on the open sheet,
    * made from the sheet's profile the way the load screen makes one. One after the other, each
    * one: a record id (001) asked from the backend, the record built and given its default values
    * (loadRow), the 001_REQUESTED and CREATED_RECORD events logged, and the record saved to the
    * Marva backend straight away, as the editor does with a new record.
    *
    * The workflow's graph is not run on them (skipGraph): it could drop a record that has just used up an id.
    *
    * @param {number} count - how many, 1 to MAX_NEW_RECORDS
    * @return {Promise<number>} - how many were made
    */
    async addNewRecords(count = 1){
      let session = this.activeSession
      if (!session){ return 0 }
      count = parseInt(count, 10)
      if (isNaN(count) || count < 1){ count = 1 }
      if (count > MAX_NEW_RECORDS){ count = MAX_NEW_RECORDS }
      if (!findBaseProfile(session.definition.profileId)){
        this.notify('The profile this workflow uses (' + session.definition.profileId + ') is not available', 'error')
        return 0
      }
      let profileStore = useProfileStore()
      let pages = this.returnLayout(session.workflowId) === 'pages'
      let made = 0
      let firstRowId = null

      // the rows go on the sheet right away, so it shows how many are coming
      let rowIds = []
      for (let i = 0; i < count; i++){
        let row = newRow('')
        row.newRecord = true
        row.skipGraph = true
        row.label = 'New record'
        row.status = 'creating'
        session.rows.push(row)
        rowIds.push(row.id)
      }

      for (let rowId of rowIds){
        // the sheet was closed, or the record was taken off it while it waited its turn
        if (!this.sessionAlive(session)){ break }
        let row = this.returnRow(rowId)
        if (!row){ continue }

        // 1. the record's id. getMarva001 does not fail, it answers with zeros when the backend can not be reached
        let marva001 = null
        try {
          marva001 = await utilsNetwork.getMarva001()
        } catch (e) {
          marva001 = null
        }
        row = this.returnRow(rowId)
        if (!this.sessionAlive(session)){ break }
        if (!row){ continue }
        if (!utilsBlankRecord.isRealId(marva001) && !profileStore.isTestEnv()){
          // without an id of its own the record can not be posted, and several of them would share the same one
          for (let id of rowIds.slice(rowIds.indexOf(rowId))){ this.removeRow(id) }
          this.notify('Could not get a record id from the Marva backend, ' + (made == 0 ? 'no new record was made' : 'stopped after ' + made + ' of ' + count + ' new records'), 'error')
          break
        }
        row.marva001 = marva001 || null
        row.eId = utilsBlankRecord.newEId()

        // 2. build it, the same steps as a record that is loaded
        await this.loadRow(rowId)
        row = this.returnRow(rowId)
        if (!this.sessionAlive(session)){ break }
        if (!row || row.status !== 'ready'){ continue }
        made++
        if (!firstRowId){ firstRowId = rowId }

        // 3. the events the load screen logs for a new record, with this record as the activeProfile (the log reads its ids from it)
        try {
          await this.withRow(rowId, async () => {
            await profileStore.logEvent('001_REQUESTED', { metadata: [marva001] })
            await profileStore.logEvent('CREATED_RECORD')
          }, 'Making a new record...')
        } catch (e) {
          console.warn('Workflows: could not log the new record', e)
        }

        // 4. saved first thing, so the record (and the id it took) is on record. Also what lets the sheet load it back
        await this.saveRow(rowId)
        if (!this.sessionAlive(session)){ break }
        this.persistSession()
      }

      if (!this.sessionAlive(session) || session !== this.activeSession){ return made }
      if (made > 0){
        this.notify(made == 1 ? 'Added a new blank record' : 'Added ' + made + ' new blank records', 'success')
        // the keyboard goes to the (first) new record, like a scan. In the single record layout the page stays where it is
        if (!pages && !this.editingCell && this.returnRow(firstRowId)){
          this.selectCell(firstRowId, 0, 0)
          leaveTheScanBox()
        }
      }
      return made
    },

    // ---------------------------------------------------------------- CIP suggestions

    /**
    * Fetch WorldCat's version of a row's record through the cip-lookup service and keep it, parsed,
    * on the row for the sheet to compare against (row.enrichment). Only when the workflow has the
    * cip-lookup or the worldcat-suggest enrichment turned on.
    * @param {string} rowId
    * @param {boolean} force - look it up again even if it was already done
    * @return {void}
    */
    async enrichRow(rowId, force = false){
      let session = this.sessionFor(rowId)
      let row = this.returnRow(rowId)
      if (!row || !row.profile || !session){ return }
      if (!worldcatLookupOn(session.definition.enrichments)){ return }
      if (row.enrichment && row.enrichment.status === 'loading'){ return }
      if (row.enrichment && !force && row.enrichment.status !== 'error'){ return }

      let query = cipQuery(row)
      if (!query){
        row.enrichment = { status: 'none', message: 'No barcode or ISBN to look the book up with' }
        return
      }
      row.enrichment = { status: 'loading', query: query }
      try {
        let data = await fetchSlot(() => { return fetchCipLookup(query, useConfigStore().returnUrls.util) })
        row = this.returnRow(rowId)
        if (!row || !this.sessionAlive(session)){ return }
        let xml = (data.bibframe && data.bibframe.record) ? data.bibframe.record.rdfxml : null
        if (data.status !== 'ok' || !xml){
          row.enrichment = { status: 'none', query: query, message: (data.messages && data.messages.length) ? data.messages.join('; ') : ('WorldCat lookup: ' + data.status) }
          return
        }
        // parsed like any record, on the parse queue, with its own throwaway id
        let suggested = await enqueue('load', () => {
          return this.buildRecordFromXml(xml, session.definition.profileId, 'cip-' + short.generate(), 'cip-lookup ' + JSON.stringify(query))
        })
        row = this.returnRow(rowId)
        if (!row || !this.sessionAlive(session)){ return }
        // LC does not use OCLC / WorldCat URIs or identifiers, take them out before anything is offered,
        // along with the converter's relations pointing back at this very record
        scrubForeignData(suggested, recordUris(row.profile))
        row.enrichment = { status: 'ready', query: query, suggested: markRaw(suggested), source: summarizeCip(data), dismissed: [] }
        // on a CIP sheet the fields the book settles take WorldCat's value right away; the plain
        // WorldCat suggestions only ever offer, nothing goes into the record without a click
        if (cipChecklistOn(session.definition.enrichments)){
          await this.autoReplaceFromSuggested(row.id)
        }
        // and a field off the sheet that WorldCat has something for is put on it
        this.revealComponentsWithSuggestions(row.id)
      } catch (e) {
        console.error('Workflows: CIP lookup failed', e)
        row = this.returnRow(rowId)
        if (row){ row.enrichment = { status: 'error', query: query, message: (e && e.message) ? e.message : String(e) } }
      }
    },

    /**
    * Take a suggested value into a cell of the record
    * @param {string} rowId
    * @param {string} componentGuid - the record component the cell belongs to
    * @param {object} suggestedPt - the suggested component it comes from
    * @param {object} cell - the cell (its propertyPath says what to copy)
    * @return {boolean}
    */
    async acceptSuggestedCell(rowId, componentGuid, suggestedPt, cell){
      if (!(await this.activateRow(rowId))){ return false }
      let profileStore = useProfileStore()
      let pt = utilsProfile.returnPt(profileStore.activeProfile, componentGuid)
      if (!pt){ return false }
      if (!copyCellValue(pt.userValue, suggestedPt.userValue, cell.propertyPath)){
        this.notify('Could not copy that value into the record', 'error')
        return false
      }
      profileStore.dataChanged()
      // a physical description taken by a click implies the color content the same as one taken on its own
      if (pt.propertyURI === EXTENT_URI){ await this.autoAddColorContent(rowId) }
      return true
    },

    /**
    * Put a corrected value into a literal cell (the call number year check), through the editor's
    * own setter so it is the same as typing it
    * @param {string} rowId
    * @param {string} componentGuid
    * @param {object} cell
    * @param {string} value
    * @param {string|null} valueGuid - the @guid of the value being replaced, if there is one
    * @return {boolean}
    */
    async setSuggestedLiteral(rowId, componentGuid, cell, value, valueGuid){
      if (!(await this.activateRow(rowId))){ return false }
      let profileStore = useProfileStore()
      await profileStore.setValueLiteral(componentGuid, valueGuid || short.generate(), cell.propertyPath, value, null)
      return true
    },

    /**
    * Put a lookup value a checklist rule expects into a cell, through the editor's own setters
    * @param {string} rowId
    * @param {string} componentGuid
    * @param {object} cell
    * @param {object} simple - {uri, label}
    * @param {string|null} replaceGuid - the value to take out first (replace mode)
    * @param {string|null} siblingGuid - an existing value to add this one next to (include mode)
    * @return {boolean}
    */
    async setSuggestedSimple(rowId, componentGuid, cell, simple, replaceGuid, siblingGuid){
      if (!(await this.activateRow(rowId))){ return false }
      let profileStore = useProfileStore()
      if (replaceGuid){
        await profileStore.removeValueSimple(componentGuid, replaceGuid)
      }
      // with a guid it can find, setValueSimple adds beside it, otherwise it builds the node
      await profileStore.setValueSimple(componentGuid, siblingGuid || short.generate(), cell.propertyPath, simple.uri, simple.label)
      return true
    },

    /**
    * Take a whole suggested component (a contributor, a note...) into the record, into the
    * component's blank instance if it has one otherwise as a new repeat of it
    * @param {string} rowId
    * @param {object} component - the workflow component {rt, id, propertyURI, label}
    * @param {object} suggestedPt
    * @return {boolean}
    */
    async acceptSuggestedComponent(rowId, component, suggestedPt){
      if (!(await this.activateRow(rowId))){ return false }
      let profileStore = useProfileStore()
      let pts = findComponentPts(profileStore.activeProfile, component)
      if (pts.length == 0){ return false }
      let target = pts.filter((pt) => { return componentIsEmpty(pt) })[0]
      if (!target){
        let last = pts[pts.length - 1]
        let newGuid = await profileStore.duplicateComponent(last['@guid'], profileStore.returnStructureByGUID(last['@guid']))
        if (!newGuid){ return false }
        target = utilsProfile.returnPt(profileStore.activeProfile, newGuid)
        if (!target){ return false }
      }
      copyComponentValue(target, suggestedPt)
      profileStore.dataChanged()
      if (component.propertyURI === EXTENT_URI){ await this.autoAddColorContent(rowId) }
      return true
    },

    /**
    * Wave a suggestion away for this sheet
    * @param {string} rowId
    * @param {string} key - the suggestion's key (see cip.compareComponent)
    */
    dismissSuggestion(rowId, key){
      let row = this.returnRow(rowId)
      if (!row || !row.enrichment){ return }
      if (!row.enrichment.dismissed){ row.enrichment.dismissed = [] }
      if (!row.enrichment.dismissed.includes(key)){ row.enrichment.dismissed.push(key) }
    },

    /**
    * Remember what a line of a component held before it was changed on the record's behalf (the CIP
    * auto replacements), so the sheet can show it and put it back: row.replaced, keyed by the line,
    * session only. `before` is the state before the first change to the line, so restoring goes
    * back to the start; a cell changed twice keeps its first old value.
    */
    noteReplaced(row, lineKey, pt, snapshot, colKey, old, now){
      if (!row.replaced){ row.replaced = {} }
      let entry = row.replaced[lineKey]
      if (!entry){
        entry = { ptGuid: pt['@guid'], before: snapshot.before, beforeType: snapshot.beforeType, cells: {} }
        row.replaced[lineKey] = entry
      }
      let cell = entry.cells[colKey]
      entry.cells[colKey] = { old: cell ? cell.old : old, new: now }
    },

    /**
    * The CIP fields the book in hand settles (cip.AUTO_REPLACE_COMPONENTS) take WorldCat's value as
    * soon as the lookup is back, without a click: a cell that differs is replaced, an empty one
    * filled, a blank line filled in whole. A cell a checklist rule governs (the encoding level...)
    * is left to the checklist (autoApplyChecklist, run again at the end for the 300 wording of what
    * came in). What was there before goes on row.replaced (noteReplaced) and it is one undo step.
    * @param {string} rowId
    * @return {number} - how many cells changed
    */
    async autoReplaceFromSuggested(rowId){
      let session = this.sessionFor(rowId)
      let row = this.returnRow(rowId)
      if (!row || !row.profile || !session || !row.enrichment || row.enrichment.status !== 'ready' || !row.enrichment.suggested){ return 0 }
      if (!cipChecklistOn(session.definition.enrichments)){ return 0 }
      let rtLookup = useProfileStore().rtLookup
      let lookupConfig = useConfigStore().lookupConfig
      let toLines = (pts) => { return pts.map((pt) => { return { pt: pt, cells: resolveComponentCells(pt, rtLookup, lookupConfig) } }) }
      let plain = (values) => { return values.map((v) => { return { label: v.label, uri: v.uri || null } }) }
      let env = useConfigStore().returnUrls.env
      let count = 0
      // the state before, for undo
      this.rememberBaseline(row)
      for (let group of columnGroupsFor(session)){
        if (!isAutoReplaced(group.component)){ continue }
        let recordLines = toLines(findComponentPts(row.profile, group.component))
        let suggestedLines = toLines(suggestedPtsFor(row.enrichment.suggested, group.component))
        if (recordLines.length == 0 || suggestedLines.length == 0){ continue }
        // a term the record holds as a bare URI and WorldCat as a bare label is one thing: get the URIs' labels first
        let bare = []
        for (let line of recordLines.concat(suggestedLines)){
          for (let column of group.columns){
            if (column.kind === 'type' || !line.cells[column.key]){ continue }
            bare = bare.concat(readCellValues(line.pt, line.cells[column.key]))
          }
        }
        await resolveLabels(bare, env)
        row = this.returnRow(rowId)
        if (!row || !this.sessionAlive(session) || !row.enrichment || row.enrichment.status !== 'ready'){ return count }
        let compared = compareComponent(group.key, group.columns, recordLines, suggestedLines, [])
        recordLines.forEach((line, i) => {
          let s = compared.suggestions[i]
          if (!s || s.open == 0){ return }
          let lineKey = group.key + '|' + line.pt['@guid']
          let snapshot = { before: JSON.parse(JSON.stringify(line.pt.userValue)), beforeType: line.pt.activeType }
          if (s.wholeLine && !group.columns.some((c) => { return c.kind !== 'type' && checklistGoverns(group.component, c.key) })){
            // the record line is blank: WorldCat's line as a whole, as accepting it would
            copyComponentValue(line.pt, s.pt)
            for (let column of group.columns){
              if (column.kind === 'type'){ continue }
              let want = s.values[column.key] || []
              if (want.length == 0){ continue }
              this.noteReplaced(row, lineKey, line.pt, snapshot, column.key, [], plain(want))
              count++
            }
            return
          }
          for (let colKey in s.cells){
            let c = s.cells[colKey]
            if (c.status !== 'add' && c.status !== 'differs'){ continue }
            if (checklistGoverns(group.component, colKey)){ continue }
            let cell = line.cells[colKey]
            if (!cell){ continue }
            let have = readCellValues(line.pt, cell)
            // a controlled value is not traded for WorldCat's bare label, that stays a chip for a person
            if (linkedToUnlinked(have, c.values)){ continue }
            let old = plain(have)
            if (!copyCellValue(line.pt.userValue, s.pt.userValue, cell.propertyPath)){ continue }
            this.noteReplaced(row, lineKey, line.pt, snapshot, colKey, old, plain(c.values))
            count++
          }
        })
      }
      if (count > 0){
        this.recordHistory(row)
        this.rowChanged(row)
      }
      // what came in from WorldCat is held to the checklist too (the 300 wording)
      count += await this.autoApplyChecklist(rowId)
      // and what it says about the book is carried to the Work (color illustrations -> color content)
      count += await this.autoAddColorContent(rowId)
      return count
    },

    /**
    * A subject heading with no thesaurus whose URI says which one it is from (an sh heading is
    * LCSH, an sj one a children's subject heading, cip.impliedSubjectSources) gets that thesaurus
    * on the record when the record loads on a CIP sheet. Written straight onto the heading's node
    * in the form the editor writes (cip.fillSubjectSources), noted on row.replaced like the other
    * things set on the record's behalf, and the row is saved like any edit.
    * @param {string} rowId
    * @return {number} - how many headings were given a thesaurus
    */
    autoFillSubjectSources(rowId){
      let session = this.sessionFor(rowId)
      let row = this.returnRow(rowId)
      if (!row || !row.profile || !session){ return 0 }
      if (!(session.definition.enrichments || []).includes(CIP_ENRICHMENT_ID)){ return 0 }
      this.rememberBaseline(row)
      let snapshots = new Map()
      let filled = fillSubjectSources(row.profile)
      if (filled.length == 0){ return 0 }
      let component = this.returnProfileComponents(session.definition.profileId).filter((c) => { return c.rt === 'Work' && c.propertyURI === filled[0].pt.propertyURI && c.label === filled[0].pt.propertyLabel })[0]
      if (component){
        let key = component.rt + '|' + component.id
        for (let f of filled){
          if (!snapshots.has(f.pt)){
            // the state before, without the source just written
            let before = JSON.parse(JSON.stringify(f.pt.userValue))
            for (let node of (before[f.pt.propertyURI] || [])){ if (node && node['@id'] === f.node['@id']){ delete node[SOURCE_KEY] } }
            snapshots.set(f.pt, { before: before, beforeType: f.pt.activeType })
          }
          this.noteReplaced(row, key + '|' + f.pt['@guid'], f.pt, snapshots.get(f.pt), SOURCE_KEY, [], [f.source])
        }
      }
      this.recordHistory(row)
      this.rowChanged(row)
      return filled.length
    },

    /**
    * What the physical description implies elsewhere: "color illustrations" in the 300 means the
    * Work's color content is color (cip.impliedColorContent). Set without a click when the Work has
    * no color content yet, through the editor's setter inside withRow, and noted on row.replaced
    * like the other auto replacements so the cell shows it was set on the record's behalf and can
    * be put back; the component is put on the sheet if it is not there. Only on a CIP sheet, once
    * WorldCat's physical description is in the record: taken on its own (autoReplaceFromSuggested)
    * or by a click on the offer (acceptSuggestedCell / acceptSuggestedComponent, after a ↶).
    * @param {string} rowId
    * @return {number} - 1 when the color content was set
    */
    async autoAddColorContent(rowId){
      let session = this.sessionFor(rowId)
      let row = this.returnRow(rowId)
      if (!row || !row.profile || !session){ return 0 }
      if (!(session.definition.enrichments || []).includes(CIP_ENRICHMENT_ID)){ return 0 }
      let implied = impliedColorContent(row.profile)
      if (!implied){ return 0 }
      let component = this.returnProfileComponents(session.definition.profileId).filter((c) => { return c.rt === 'Work' && c.propertyURI === implied.pt.propertyURI && c.label === implied.pt.propertyLabel })[0]
      if (!component){ return 0 }
      let cells = resolveComponentCells(implied.pt, useProfileStore().rtLookup, useConfigStore().lookupConfig)
      let colKey = Object.keys(cells).filter((k) => { return cells[k].kind === 'field' })[0]
      if (!colKey){ return 0 }
      let cell = cells[colKey]
      this.rememberBaseline(row)
      let snapshot = { before: JSON.parse(JSON.stringify(implied.pt.userValue)), beforeType: implied.pt.activeType }
      let done = 0
      await this.withRow(rowId, async () => {
        try {
          await useProfileStore().setValueSimple(implied.pt['@guid'], short.generate(), cell.propertyPath, implied.value.uri, implied.value.label)
          done = 1
        } catch (e) {
          console.error('Workflows: could not set the color content', e)
        }
      }, 'Setting the color content...')
      if (!done){ return 0 }
      row = this.returnRow(rowId)
      if (!row){ return 0 }
      let key = component.rt + '|' + component.id
      this.noteReplaced(row, key + '|' + implied.pt['@guid'], implied.pt, snapshot, colKey, [], [implied.value])
      this.recordHistory(row)
      this.rowChanged(row)
      // on the sheet, where the replaced note can be seen and put back
      if (session === this.activeSession){
        let shown = session.definition.components.some((c) => { return c.rt + '|' + c.id === key }) && !(session.hiddenComponents || []).includes(key)
        if (!shown){
          // not among the sheet's fields at all (a field set without it was applied): in at its standard
          // place, after illustrative content, rather than on the end. addComponent then shows and remembers it
          let standard = STANDARD_PLACEMENTS[session.workflowId]
          let placed = standard ? placeComponents(session.definition.components, standard.place.filter((p) => { return p.rt + '|' + p.id === key }), [component], false) : null
          if (placed){
            session.definition.components = placed
            // the selection is by column position, it would land on a different column now
            this.selectedCell = null
          }
          this.addComponent(component)
          this.notify('Put on the sheet: ' + component.label + ', set to color from the physical description', 'info')
        }
      }
      return done
    },

    /**
    * The CIP checklist's fixed expectations on the fields the book settles (cip.AUTO_REPLACE_COMPONENTS)
    * are set without a click: the encoding level, the description conventions and language, the
    * authentication code, the 300 wording. Through the editor's own setters, with the row made the
    * activeProfile for the moment (withRow), exactly as accepting each one would. What was there goes
    * on row.replaced (noteReplaced). Only on a sheet with the CIP enrichment; run when a record is
    * loaded and again after WorldCat's values come in.
    * @param {string} rowId
    * @return {number} - how many cells changed
    */
    async autoApplyChecklist(rowId){
      let session = this.sessionFor(rowId)
      let row = this.returnRow(rowId)
      if (!row || !row.profile || (row.status != 'ready' && row.status != 'loading') || !session){ return 0 }
      if (!(session.definition.enrichments || []).includes(CIP_ENRICHMENT_ID)){ return 0 }
      let rtLookup = useProfileStore().rtLookup
      let lookupConfig = useConfigStore().lookupConfig
      let context = { hasSeries: hasSeriesStatement(row.profile) }
      let plain = (values) => { return values.map((v) => { return { label: v.label, uri: v.uri || null } }) }
      let todo = []
      for (let group of columnGroupsFor(session)){
        if (!isAutoReplaced(group.component)){ continue }
        let lines = findComponentPts(row.profile, group.component).map((pt) => { return { pt: pt, cells: resolveComponentCells(pt, rtLookup, lookupConfig), suggestion: null } })
        applyChecklistRules(group.key, group, lines, context, [])
        for (let line of lines){
          if (!line.suggestion){ continue }
          for (let colKey in line.suggestion.cells){
            let finding = line.suggestion.cells[colKey]
            if (finding.status !== 'add' && finding.status !== 'differs'){ continue }
            if (!finding.simple && typeof finding.literal !== 'string'){ continue }
            let cell = line.cells[colKey]
            if (!cell){ continue }
            todo.push({ lineKey: group.key + '|' + line.pt['@guid'], pt: line.pt, cell: cell, colKey: colKey, finding: finding, old: plain(readCellValues(line.pt, cell)) })
          }
        }
      }
      if (todo.length == 0){ return 0 }
      this.rememberBaseline(row)
      let snapshots = {}
      for (let t of todo){
        if (!snapshots[t.lineKey]){ snapshots[t.lineKey] = { before: JSON.parse(JSON.stringify(t.pt.userValue)), beforeType: t.pt.activeType } }
      }
      let done = 0
      await this.withRow(rowId, async () => {
        let profileStore = useProfileStore()
        for (let t of todo){
          try {
            if (t.finding.simple){
              if (t.finding.replaceGuid){ await profileStore.removeValueSimple(t.pt['@guid'], t.finding.replaceGuid) }
              await profileStore.setValueSimple(t.pt['@guid'], t.finding.siblingGuid || short.generate(), t.cell.propertyPath, t.finding.simple.uri, t.finding.simple.label)
            } else {
              await profileStore.setValueLiteral(t.pt['@guid'], t.finding.valueGuid || short.generate(), t.cell.propertyPath, t.finding.literal, null)
            }
            this.noteReplaced(row, t.lineKey, t.pt, snapshots[t.lineKey], t.colKey, t.old, plain(t.finding.values))
            done++
          } catch (e) {
            console.error('Workflows: could not apply the checklist to', t.colKey, e)
          }
        }
      }, 'Applying the CIP checklist...')
      if (done == 0){ return 0 }
      row = this.returnRow(rowId)
      if (row){
        this.recordHistory(row)
        this.rowChanged(row)
      }
      return done
    },

    /**
    * Once WorldCat's record is in for a row, a component of the profile that is not on the sheet, or
    * is hidden, but holds values the record lacks or differs from is put on the sheet, so nothing
    * WorldCat offers goes unseen. Only this session's component list changes, the workflow it was
    * started from keeps its default; the components that never take WorldCat data stay off.
    * @param {string} rowId
    * @return {array} - the labels of the components added
    */
    revealComponentsWithSuggestions(rowId){
      // only the open sheet has components to put on it, a test record is not shown
      let session = this.activeSession
      let row = session ? session.rows.filter((r) => { return r.id === rowId })[0] : null
      if (!row || !row.profile || !session || !row.enrichment || row.enrichment.status !== 'ready' || !row.enrichment.suggested){ return [] }
      let rtLookup = useProfileStore().rtLookup
      let lookupConfig = useConfigStore().lookupConfig
      let toLines = (pts) => { return pts.map((pt) => { return { pt: pt, cells: resolveComponentCells(pt, rtLookup, lookupConfig) } }) }
      // what is not shown: the profile's components that are not in the sheet, and the sheet's hidden ones
      let candidates = this.addableComponents.map((c) => { return { component: c, columns: this.returnComponentColumns(session.definition.profileId, c) } })
      for (let group of this.columnGroups){
        if (group.hidden){ candidates.push({ component: group.component, columns: group.columns }) }
      }
      let added = []
      for (let { component, columns } of candidates){
        if (columns.length == 0 || suggestionsHidden(component)){ continue }
        // the same lining up the sheet does, a series the record has under the other component is not new
        let seriesElsewhere = recordSeriesTitles(row.profile, component)
        let suggestedLines = toLines(suggestedPtsFor(row.enrichment.suggested, component).filter((pt) => { return !isSeriesAlreadyInRecord(pt, seriesElsewhere) }))
        if (suggestedLines.length == 0){ continue }
        let key = component.rt + '|' + component.id
        let compared = compareComponent(key, columns, toLines(findComponentPts(row.profile, component)), suggestedLines, [])
        let open = compared.ghosts.length + compared.suggestions.reduce((n, s) => { return n + (s ? s.open : 0) }, 0)
        if (open == 0){ continue }
        this.addComponent(component)
        added.push(component.label)
      }
      if (added.length > 0){
        this.notify('Put on the sheet, WorldCat has values for: ' + added.join(', '), 'info')
      }
      return added
    },

    /**
    * Put back what a line of a component held before the CIP auto replacements changed it
    * @param {string} rowId
    * @param {string} lineKey - groupKey|ptGuid, the key in row.replaced
    * @return {boolean}
    */
    restoreReplaced(rowId, lineKey){
      let row = this.returnRow(rowId)
      let entry = (row && row.replaced) ? row.replaced[lineKey] : null
      if (!entry || !row.profile){ return false }
      let pt = utilsProfile.returnPt(row.profile, entry.ptGuid)
      if (!pt){ return false }
      this.rememberBaseline(row)
      pt.userValue = JSON.parse(JSON.stringify(entry.before))
      pt.activeType = entry.beforeType
      delete row.replaced[lineKey]
      this.recordHistory(row)
      this.rowChanged(row)
      return true
    },

    // ---------------------------------------------------------------- the workflow's graph

    /**
    * The record is on the sheet: the first one to come in gets the keyboard, so the sheet can be
    * worked without a click
    * @param {object} row
    * @param {object} session
    */
    markReady(row, session){
      row.status = 'ready'
      if (session !== this.activeSession || this.selectedCell || this.editingCell){ return }
      if (session.resumeRowId){
        // a reopened sheet: the keyboard goes to the record it was last on, when that one is in.
        // If that record is gone or could not load, the usual rule
        let target = session.rows.filter((r) => { return r.id === session.resumeRowId })[0]
        if (target && target.status !== 'error'){
          if (row.id !== session.resumeRowId){ return }
          session.resumeRowId = null
          this.selectCell(row.id, 0, 0)
          leaveTheScanBox()
          return
        }
        session.resumeRowId = null
      }
      if (session.rows.indexOf(row) === session.rows.findIndex((r) => { return r.status === 'ready' })){
        this.selectCell(row.id, 0, 0)
        leaveTheScanBox()
      }
    },

    /**
    * The record the open sheet is on now, remembered in this browser so the sheet reopens on it
    * (openSession). From selectCell, and from the single record layout when it turns to a record
    * that is still loading (no cell to select on it).
    * @param {string} rowId
    */
    noteLastRow(rowId){
      let session = this.sessionFor(rowId)
      if (!session || session.test || session !== this.activeSession){ return }
      setLastRow(session.id, rowId)
    },

    /**
    * The record a sheet was last on in this browser, if it is still in the sheet
    * @param {object} session
    * @return {string|null} - the row id
    */
    returnLastRow(session){
      if (!session || session.test){ return null }
      let rowId = getLastRow(session.id)
      return (rowId && session.rows.some((r) => { return r.id === rowId })) ? rowId : null
    },

    /**
    * The source node's ports for the session's profile and the enrichments that are on
    * @param {object} session
    * @return {array} - from ports.listSourcePorts
    */
    graphPortGroups(session){
      let profileId = session.definition.profileId
      return listSourcePorts(this.returnProfileComponents(profileId), (c) => { return this.returnComponentColumns(profileId, c) }, session.definition.enrichments || [])
    },

    /**
    * Run the workflow's graph over a record, once it is loaded and enriched (lib/workflows/graph).
    * The graph changes the record through the editor's own setters (so undo works) and can drop
    * it: the row is then taken off the sheet and listed under the sheet's dropped records. What
    * was done is kept on row.graphLog, shown under the record's label.
    * @param {string} rowId
    * @return {object|null} - what run.runGraph came to ({dropped, reason, log, changes}), null when there is no graph
    */
    async runGraphOnRow(rowId){
      let session = this.sessionFor(rowId)
      let row = this.returnRow(rowId)
      if (!row || !row.profile || !session){ return null }
      let graph = session.definition.graph
      if (!graph || !graph.editor){ return null }

      let rtLookup = useProfileStore().rtLookup
      let lookupConfig = useConfigStore().lookupConfig
      let groups = this.graphPortGroups(session)
      let suggested = (row.enrichment && row.enrichment.status == 'ready') ? row.enrichment.suggested : null
      let enrichmentRecords = { worldcat: suggested }
      let facts = { worldcat: { found: !!suggested, format: suggested ? ((inspectRecord(suggested) || {}).format || null) : null } }
      let source = readSourceValues(row.profile, groups, enrichmentRecords, facts, rtLookup, lookupConfig)
      row.graphLog = []
      if (suggested && row.enrichment.source && row.enrichment.source.otherCandidates > 0){
        row.graphLog.push({ nodeId: null, title: 'WorldCat', message: 'Took the recommended record (' + row.enrichment.source.oclcNumber + ') of ' + (row.enrichment.source.otherCandidates + 1) + ' candidates', level: 'info' })
      }

      let components = this.returnProfileComponents(session.definition.profileId)
      this.rememberBaseline(row)
      let result = await this.withRow(rowId, async () => {
        let changes = 0
        let context = {
          log: (entry) => { row.graphLog.push(entry) },
          write: async (targetKey, lineIndex, entry, mode, node) => {
            let outcome = await this.graphWrite(row, components, targetKey, lineIndex, entry, mode, node, rtLookup, lookupConfig)
            if (outcome.done){ changes++ }
            return outcome.why
          },
        }
        let outcome = await runGraph(graph.editor, source.values, context)
        outcome.changes = changes
        return outcome
      }, 'Running the workflow...')
      if (!result){ return null }

      row = this.returnRow(rowId)
      if (!row || !this.sessionAlive(session)){ return result }
      if (result.changes > 0){
        this.recordHistory(row)
        this.rowChanged(row)
        row.dirty = true
      }
      if (result.dropped){
        this.dropRow(row, result.reason)
      }
      return result
    },

    /**
    * One write of the graph into a field of the record (the context run.js hands a Set value /
    * Copy value node). A value that comes from a record (the record's own, or WorldCat's) goes
    * over as its value nodes the way a paste does, with the same checks on the kind of field and
    * the vocabulary; a constant goes through the editor's setters.
    * @param {object} row
    * @param {array} components - the profile's components
    * @param {string} targetKey - the port key of the field to write
    * @param {number} lineIndex - which line of the component (the one the node ran for)
    * @param {object} entry - the value (lib/workflows/graph/values)
    * @param {string} mode - ifEmpty | replace | add
    * @param {object} node - the node state, for the log
    * @return {object} - { done, why }: done when the record changed, why when it could not be (null when there was nothing to do)
    */
    async graphWrite(row, components, targetKey, lineIndex, entry, mode, node, rtLookup, lookupConfig){
      let parsed = parsePortKey(targetKey)
      if (!parsed || !parsed.columnKey || parsed.origin !== RECORD_ORIGIN){ return { done: false, why: 'the field to write to is not a field of the record' } }
      let component = components.filter((c) => { return c.rt === parsed.rt && c.id === parsed.componentId })[0]
      if (!component){ return { done: false, why: 'the profile has no field ' + parsed.componentId } }
      let profileStore = useProfileStore()
      let pts = findComponentPts(profileStore.activeProfile, component)
      if (pts.length == 0){ return { done: false, why: 'the record has no "' + component.label + '"' } }
      let pt = pts[lineIndex] || pts[0]
      let cells = resolveComponentCells(pt, rtLookup, lookupConfig)
      let cell = cells[parsed.columnKey]
      let column = this.returnComponentColumns(this.sessionFor(row.id).definition.profileId, component).filter((c) => { return c.key === parsed.columnKey })[0]
      let where = component.label + ' / ' + (column ? column.label : parsed.columnKey)
      if (!cell || cell.kind != 'field'){ return { done: false, why: 'this line of "' + component.label + '" has no field "' + (column ? column.label : parsed.columnKey) + '"' } }
      if (cell.fieldType == 'RDFTYPE'){ return { done: false, why: 'the type field "' + where + '" can not be set by the workflow' } }
      let existing = readCellValues(pt, cell)
      if (mode === 'ifEmpty' && existing.length > 0){ return { done: false, why: null } }
      let before = existing.map((v) => { return v.label || v.uri }).join('; ')
      let now = entryText(entry)

      if (entry.pt && entry.cell){
        // a value out of a record (this one or WorldCat's): its value nodes go over as a paste would
        let payload = copyPayload(entry.pt, entry.cell, { label: where }, now, null)
        if (payload && entry.guid){ payload.nodes = payload.nodes.filter((n) => { return n['@guid'] === entry.guid }) }
        if (!payload || payload.nodes.length == 0){ return { done: false, why: 'nothing to copy into ' + where } }
        let why = incompatible(payload, cell)
        if (why){ return { done: false, why: why + ' (' + where + ')' } }
        if (!writeCellNodes(pt, cell, payload, mode === 'add')){ return { done: false, why: 'could not write to ' + where } }
        profileStore.dataChanged()
      } else if (cell.fieldType == 'LITERAL'){
        if (entry.uri && !entry.literal){ return { done: false, why: '"' + where + '" takes text, not a linked value' } }
        let valueGuid = (mode === 'replace' && existing[0] && existing[0].guid) ? existing[0].guid : short.generate()
        await profileStore.setValueLiteral(pt['@guid'], valueGuid, cell.propertyPath, now, entry.lang || null)
      } else {
        if (!entry.uri){ return { done: false, why: '"' + where + '" takes a linked value, give the node a URI' } }
        if (mode === 'replace'){
          for (let v of existing){ if (v.guid){ await profileStore.removeValueSimple(pt['@guid'], v.guid) } }
        }
        await profileStore.setValueSimple(pt['@guid'], short.generate(), cell.propertyPath, entry.uri, entry.label || entry.uri)
      }
      row.graphLog.push({
        nodeId: node ? node.id : null,
        title: node ? node.title : 'Graph',
        message: 'Set ' + where + (pts.length > 1 ? ' (line ' + (lineIndex + 1) + ')' : '') + ' to "' + now + '"' + (before ? ' (was "' + before + '")' : ' (was empty)'),
        level: 'change',
        // the parts, for the builder's test node (before / after)
        where: where + (pts.length > 1 ? ' (line ' + (lineIndex + 1) + ')' : ''),
        before: before,
        after: (mode === 'add' && before) ? before + '; ' + now : now,
      })
      return { done: true, why: null }
    },

    /**
    * The graph dropped a record: off the sheet and onto the session's dropped list
    * @param {object} row
    * @param {string} reason
    */
    dropRow(row, reason){
      let s = this.sessionFor(row.id)
      if (!s){ return }
      if (!s.dropped){ s.dropped = [] }
      let entry = { id: row.id, sourceUrl: row.sourceUrl, scanned: row.scanned, label: row.label, lccn: row.lccn, reason: reason, at: Date.now() }
      // a new blank record has no source to load again, it comes back from its saved copy
      if (row.newRecord){ Object.assign(entry, { newRecord: true, eId: row.eId, marva001: row.marva001, saved: row.saved }) }
      // the test node shows what the graph did up to the drop, a sheet's dropped list is stored without it
      if (s.test){ entry.log = row.graphLog }
      s.dropped.push(entry)
      this.removeRow(row.id)
      if (s === this.activeSession){ this.notify('Dropped "' + (row.label || row.scanned) + '": ' + reason, 'warning') }
    },

    /**
    * Put a dropped record back on the sheet, loaded without the graph
    * @param {string} id - the dropped entry's id
    */
    async restoreDropped(id){
      let s = this.activeSession
      if (!s || !s.dropped){ return }
      let entry = s.dropped.filter((d) => { return d.id === id })[0]
      if (!entry){ return }
      s.dropped = s.dropped.filter((d) => { return d.id !== id })
      let row = newRow(entry.scanned)
      row.sourceUrl = entry.sourceUrl
      row.label = entry.label
      row.lccn = entry.lccn
      row.skipGraph = true
      if (entry.newRecord){ Object.assign(row, { newRecord: true, eId: entry.eId, marva001: entry.marva001, saved: !!entry.saved }) }
      s.rows.push(row)
      await this.loadRow(row.id)
      this.persistSession()
    },

    forgetDropped(id){
      let s = this.activeSession
      if (!s || !s.dropped){ return }
      s.dropped = s.dropped.filter((d) => { return d.id !== id })
      this.persistSession()
    },

    /**
    * Run the graph on a record again, from the record's label
    * @param {string} rowId
    */
    async rerunGraph(rowId){
      let row = this.returnRow(rowId)
      if (!row || row.status != 'ready'){ return }
      let outcome = await this.runGraphOnRow(rowId)
      if (outcome && !outcome.dropped){
        this.notify('Ran the workflow on "' + (row.label || row.scanned) + '": ' + outcome.changes + (outcome.changes == 1 ? ' change' : ' changes'), 'info')
      }
    },

    /**
    * The builder's Test node: load one record the way a sheet would (search, fetch, the enrichments, the
    * CIP steps) into a throwaway session, run the graph on it, and report what it did. The record is let
    * go afterwards, nothing is stored and the open sheet is not touched.
    * @param {object} definition - the builder's draft (profileId, components, enrichments, graph)
    * @param {string} identifier - a LCCN, ISBN, barcode, FOLIO UUID or record URL
    * @return {object} - { identifier, error, label, lccn, pickReason, dropped, reason, log, changes }
    */
    async testGraph(definition, identifier){
      identifier = (identifier || '').trim()
      let result = { identifier: identifier, error: null, label: null, lccn: null, pickReason: null, dropped: false, reason: null, log: [], changes: 0 }
      if (identifier == ''){ result.error = 'Type a LCCN, ISBN, barcode or FOLIO UUID first'; return result }
      if (this.testSession){ result.error = 'A test is already running'; return result }
      let resolved = this.resolveDefinition(definition)
      if (!resolved){ result.error = 'The profile ' + definition.profileId + ' is not loaded'; return result }
      let session = {
        id: 'test-' + short.generate(),
        workflowId: definition.id || 'draft',
        name: 'Test',
        test: true,
        created: Date.now(),
        definition: resolved,
        hiddenComponents: [],
        dropped: [],
        rows: [],
      }
      this.testSession = session
      // the store hands back a reactive proxy of what was put in it, the liveness checks compare against that
      session = this.testSession
      try {
        await this.scan(identifier, true, session)
        let row = session.rows[0]
        let dropped = session.dropped[0]
        if (dropped){
          result.dropped = true
          result.reason = dropped.reason
          result.label = dropped.label
          result.lccn = dropped.lccn
          result.log = dropped.log || []
        } else if (row){
          result.label = row.label
          result.lccn = row.lccn
          result.pickReason = row.pickReason || null
          result.log = row.graphLog || []
          if (row.status === 'error'){ result.error = row.error || 'The record could not be loaded' }
          else if (row.status !== 'ready'){ result.error = 'The record did not finish loading (' + row.status + ')' }
        } else {
          result.error = 'The record could not be loaded'
        }
        result.changes = result.log.filter((e) => { return e.level === 'change' }).length
      } catch (e) {
        console.error('Workflows: the test could not be run', e)
        result.error = (e && e.message) ? e.message : String(e)
      } finally {
        for (let r of session.rows){ baseline.delete(r.id) }
        for (let d of session.dropped){ baseline.delete(d.id) }
        if (this.testSession === session){ this.testSession = null }
      }
      return result
    },

    /**
    * Take a record off its sheet. The record itself is not deleted.
    * @param {string} rowId
    * @param {boolean} undoable - the user took it off (the X on the record): it goes on the undo stack
    *   and ctrl+z puts it back where it was, as it was. Otherwise (a scan that found nothing, a record
    *   the graph dropped) it is gone, and its history with it.
    * @return {void}
    */
    removeRow(rowId, undoable = false){
      let s = this.sessionFor(rowId)
      if (!s){ return }
      let index = s.rows.findIndex((r) => { return r.id === rowId })
      if (index < 0){ return }
      // a new blank record still waiting to be made is just dropped, there is no record to put back
      if (undoable && s === this.activeSession && s.rows[index].status !== 'creating'){
        // the record's own changes stay on the stack under this, they can be undone again once it is back
        undoStack.push({ kind: 'remove', rowId: rowId, row: s.rows[index], index: index, editKey: null, group: null })
        if (undoStack.length > HISTORY_LIMIT){ undoStack.shift() }
        redoStack = []
      } else {
        undoStack = undoStack.filter((e) => { return e.rowId !== rowId })
        redoStack = redoStack.filter((e) => { return e.rowId !== rowId })
        baseline.delete(rowId)
      }
      this.historySize = { undo: undoStack.length, redo: redoStack.length }
      this.detachRow(s, rowId)
    },

    /**
    * The part of removing a record that is the same whether it can be undone or not: let go of
    * whatever was pointing at it and take it out of the session's rows
    * @param {object} s - the session
    * @param {string} rowId
    * @return {void}
    */
    detachRow(s, rowId){
      if (this.editingCell && this.editingCell.rowId === rowId){ this.editingCell = null }
      if (this.selectedCell && this.selectedCell.rowId === rowId){ this.selectedCell = null }
      if (this.copying && this.copying.rowId === rowId){ this.copying = null }
      if (this.activeRowId === rowId){
        this.activeRowId = null
        useProfileStore().prepareForNewRecord()
      }
      s.rows = s.rows.filter((r) => { return r.id !== rowId })
      if (s === this.activeSession){ this.persistSession() }
    },

    /**
    * Undo / redo of a record taken off the sheet with its X (the 'remove' entries of the stacks):
    * undoing puts the record back where it was, with its edits, redoing takes it off again
    * @param {object} entry - { kind: 'remove', rowId, row, index }
    * @param {boolean} redo
    * @return {boolean} - was it done
    */
    undoRemove(entry, redo){
      let s = this.activeSession
      if (!s){ return false }
      let index = s.rows.findIndex((r) => { return r.id === entry.rowId })
      if (redo){
        if (index < 0){ return false }
        entry.row = s.rows[index]
        entry.index = index
        this.detachRow(s, entry.rowId)
        return true
      }
      if (index > -1){ return false }
      s.rows.splice(Math.min(entry.index, s.rows.length), 0, entry.row)
      let row = this.returnRow(entry.rowId)
      // it was taken off while it was still coming in (or had failed to): start over
      if (row && row.status !== 'ready'){ this.loadRow(row.id) }
      this.persistSession()
      return true
    },

    toggleDone(rowId){
      let row = this.returnRow(rowId)
      if (!row){ return }
      row.done = !row.done
      this.persistSession()
    },

    // ---------------------------------------------------------------- editing

    /**
    * Make the row's record the profile store's activeProfile so it can be edited.
    * If another row was active and has unsaved edits it is saved first.
    * @param {string} rowId
    * @return {boolean} - is the row active now
    */
    async activateRow(rowId){
      let row = this.returnRow(rowId)
      if (!row || row.status != 'ready'){ return false }
      // wait out anything that is borrowing the activeProfile
      await opChain
      // the state to go back to with undo, from before whatever is about to be done
      this.rememberBaseline(row)
      if (this.activeRowId === rowId && useProfileStore().activeProfile === row.profile){ return true }

      let previous = this.activeRow
      if (previous && previous.dirty && previous.status == 'ready'){
        window.clearTimeout(saveTimeout)
        await this.saveRow(previous.id)
      }

      row = this.returnRow(rowId)
      if (!row){ return false }
      useProfileStore().activeProfile = row.profile
      this.activeRowId = rowId
      return true
    },

    // ---------------------------------------------------------------- undo / redo

    /**
    * Take note of what the record looks like now, if it hasn't been yet (or it was reloaded since)
    * @param {object} row
    * @return {void}
    */
    rememberBaseline(row){
      if (!row || !row.profile){ return }
      let known = baseline.get(row.id)
      if (!known || known.profile !== row.profile){
        baseline.set(row.id, { profile: row.profile, state: JSON.stringify(row.profile) })
      }
    },

    /**
    * The record changed: its previous state goes on the undo stack. Typing in an open cell is
    * one change however many keys it took, changes made as a group (a column paste) undo together
    * @param {object} row
    * @return {void}
    */
    recordHistory(row){
      if (this.isTestRow(row)){ return }
      let known = baseline.get(row.id)
      let state = JSON.stringify(row.profile)
      if (!known || known.profile !== row.profile){
        baseline.set(row.id, { profile: row.profile, state: state })
        return
      }
      if (known.state === state){ return }
      let editKey = this.editingCell ? (this.editingCell.rowId + '|' + this.editingCell.guid + '|' + this.editingCell.key) : null
      let top = undoStack[undoStack.length - 1]
      let sameEdit = editKey && top && top.rowId === row.id && top.editKey === editKey
      if (!sameEdit){
        undoStack.push({ rowId: row.id, state: known.state, editKey: editKey, group: historyGroup })
        if (undoStack.length > HISTORY_LIMIT){ undoStack.shift() }
        redoStack = []
        this.historySize = { undo: undoStack.length, redo: redoStack.length }
      }
      known.state = state
    },

    /**
    * Take back the last change (ctrl+z), or put it back again (shift+ctrl+z). A change is an edit
    * to a record, or a record taken off the sheet with its X (removeRow).
    * @param {boolean} redo
    * @return {void}
    */
    async undo(redo = false){
      if (this.editingCell || this.busy){ return }
      let from = redo ? redoStack : undoStack
      let to = redo ? undoStack : redoStack
      // the entries made as one group go together
      let entries = []
      let entry = from.pop()
      while (entry){
        entries.push(entry)
        let next = from[from.length - 1]
        if (entry.group && next && next.group === entry.group){ entry = from.pop() } else { break }
      }
      if (entries.length == 0){
        this.notify(redo ? 'Nothing to redo' : 'Nothing to undo', 'info')
        return
      }
      let group = entries.length > 1 ? short.generate() : null
      let restored = 0
      let lastRow = null
      // a record put back on the sheet, or taken off it again
      let moved = null
      restoring = true
      try {
        for (let e of entries){
          if (e.kind === 'remove'){
            if (this.undoRemove(e, redo)){
              to.push(e)
              moved = e.row
            }
            continue
          }
          let row = this.returnRow(e.rowId)
          if (!row || row.status != 'ready'){ continue }
          if (!(await this.activateRow(e.rowId))){ continue }
          to.push({ rowId: e.rowId, state: JSON.stringify(row.profile), editKey: null, group: group || e.group })
          row.profile = JSON.parse(e.state)
          useProfileStore().activeProfile = row.profile
          baseline.set(row.id, { profile: row.profile, state: e.state })
          this.rowChanged(row)
          restored++
          lastRow = row
        }
      } finally {
        restoring = false
      }
      this.historySize = { undo: undoStack.length, redo: redoStack.length }
      if (moved){
        let name = '"' + (moved.label || moved.scanned) + '"'
        if (redo){
          this.notify('Took ' + name + ' off the sheet again', 'info')
        } else {
          if (moved.status === 'ready'){ this.selectCell(moved.id, 0, 0) }
          this.notify('Put ' + name + ' back on the sheet', 'info')
        }
        return
      }
      if (restored == 0){ return }
      // show where it happened
      if (lastRow && (!this.selectedCell || this.selectedCell.rowId !== lastRow.id)){ this.selectCell(lastRow.id, 0, 0) }
      let what = (restored > 1) ? restored + ' records' : ((lastRow.label || lastRow.scanned))
      this.notify((redo ? 'Redid the change to ' : 'Undid the change to ') + what, 'info')
    },

    /**
    * Put a cell into edit mode
    * @param {string} rowId
    * @param {string} guid - the guid of the component
    * @param {string} key - the key of the column in the component
    * @return {boolean}
    */
    async editCell(rowId, guid, key){
      if (this.busy){ return false }
      if (this.editingCell && this.editingCell.rowId === rowId && this.editingCell.guid === guid && this.editingCell.key === key){ return true }
      if (!(await this.activateRow(rowId))){ return false }
      this.editingCell = { rowId: rowId, guid: guid, key: key }
      return true
    },

    stopEditing(){
      this.editingCell = null
    },

    selectCell(rowId, line, col){
      // moving to another cell is done with the one being edited
      if (this.editingCell && (this.editingCell.rowId !== rowId || !this.isSelected(rowId, line, col))){
        this.editingCell = null
      }
      this.selectedColumn = null
      this.selectedCell = { rowId: rowId, line: line, col: col }
      this.noteLastRow(rowId)
    },

    /**
    * Select a whole column, by its header. The cells are not edited this way, a column is selected to paste down it
    * @param {string} groupKey
    * @param {string} columnKey
    * @return {void}
    */
    selectColumn(groupKey, columnKey){
      this.stopEditing()
      this.selectedCell = null
      this.selectedColumn = { groupKey: groupKey, columnKey: columnKey }
    },

    isColumnSelected(groupKey, columnKey){
      let c = this.selectedColumn
      return !!c && c.groupKey === groupKey && c.columnKey === columnKey
    },

    // ---------------------------------------------------------------- copy and paste, see lib/workflows/clipboard.js

    /**
    * Copy a cell: its text onto the clipboard, what it holds kept for a paste into another cell
    * @param {string} rowId
    * @param {object} pt - the component the cell is in
    * @param {object} cell
    * @param {object} column
    * @param {string} text - what the cell shows
    * @param {string|null} templateId - the template (Type) the component uses
    * @return {boolean}
    */
    async copyCell(rowId, pt, cell, column, text, templateId){
      let payload = copyPayload(pt, cell, column, text, templateId)
      if (!payload){ return false }
      try {
        await navigator.clipboard.writeText(text)
      } catch (e) {
        this.notify('Could not copy to the clipboard', 'error')
        return false
      }
      rememberCopy(payload)
      this.copying = { rowId: rowId, guid: cell.guid, key: column.key, text: text }
      return true
    },

    /**
    * Done copying: the outline goes, and the kept copy with it (the text stays on the clipboard as text)
    */
    stopCopying(){
      this.copying = null
      forgetCopies()
    },

    /**
    * The kept copy for what was pasted, if it came from a cell
    * @param {string} text - the text pasted
    * @return {object|null}
    */
    pastedPayload(text){
      return recallCopy(text)
    },

    /**
    * Paste a copied cell into a cell: over what the cell has, or onto a gray line below a
    * component where it makes a new one. Says why when it can't.
    * @param {string} rowId
    * @param {object|null} pt - the component on the line, null on a gray line
    * @param {object|null} cell - the cell of pt for the column, null when the field is not part of it
    * @param {object} group - the column group
    * @param {object} column
    * @param {object} payload - from pastedPayload
    * @param {string} mode - 'replace' | 'add'
    * @return {boolean}
    */
    async pasteIntoCell(rowId, pt, cell, group, column, payload, mode = 'replace'){
      if (!payload){ return false }
      if (!(await this.activateRow(rowId))){ return false }
      let profileStore = useProfileStore()
      let rtLookup = profileStore.rtLookup
      let lookupConfig = useConfigStore().lookupConfig

      if (pt && !cell){
        let cells = resolveComponentCells(pt, rtLookup, lookupConfig)
        let typeCell = Object.values(cells).filter((c) => { return c.kind == 'type' && c.depth == 0 })[0]
        this.notify('"' + column.label + '" is not a field of ' + (typeCell ? '"' + typeCell.active.resourceLabel + '"' : 'this component') + ', nothing pasted', 'error')
        return false
      }

      if (!pt){
        // a gray line under the component's lines: a new one of the component takes the value
        let pts = findComponentPts(profileStore.activeProfile, group.component)
        if (pts.length == 0){ return false }
        let last = pts[pts.length - 1]
        let newGuid = await profileStore.duplicateComponent(last['@guid'], profileStore.returnStructureByGUID(last['@guid']))
        if (!newGuid){
          this.notify('Could not add another "' + group.component.label + '"', 'error')
          return false
        }
        pt = utilsProfile.returnPt(profileStore.activeProfile, newGuid)
        if (!pt){ return false }
        let cells = resolveComponentCells(pt, rtLookup, lookupConfig)
        cell = cells[column.key] || null
        if (!cell){
          // the field belongs to another template of the component (a Dewey field under a LCC line): use the copied value's
          let typeCell = Object.values(cells).filter((c) => { return c.kind == 'type' && c.depth == 0 })[0]
          let wanted = payload.templateId ? rtLookup[payload.templateId] : null
          if (typeCell && wanted && typeCell.options.some((o) => { return o.id === wanted.id })){
            profileStore.changeRefTemplate(newGuid, typeCell.propertyPath, JSON.parse(JSON.stringify(wanted)), JSON.parse(JSON.stringify(typeCell.active)))
            pt = utilsProfile.returnPt(profileStore.activeProfile, newGuid)
            cells = resolveComponentCells(pt, rtLookup, lookupConfig)
            cell = cells[column.key] || null
          }
        }
        if (!cell){
          this.notify('"' + column.label + '" is not a field of a new "' + group.component.label + '", nothing pasted', 'error')
          profileStore.dataChanged()
          return false
        }
      }

      let why = incompatible(payload, cell)
      if (why){
        this.notify(why + ', nothing pasted', 'error')
        return false
      }
      let live = utilsProfile.returnPt(profileStore.activeProfile, cell.guid)
      if (!live){ return false }
      let ok
      if (cell.fieldType == 'RDFTYPE'){
        profileStore.setValueRdfTypePicklist(cell.guid, pastedTypeUris(payload, live, mode == 'add'))
        ok = true
      } else {
        ok = writeCellNodes(live, cell, payload, mode == 'add')
        if (ok){ profileStore.dataChanged() }
      }
      if (!ok){ this.notify('Could not paste into that cell', 'error') }
      return ok
    },

    /**
    * A paste landed on a selected column: look at what is down it and ask how to paste
    * @param {object} group
    * @param {object} column
    * @param {object} payload
    * @return {void}
    */
    askColumnPaste(group, column, payload){
      let targets = this.columnPasteTargets(group, column)
      let compatible = targets.filter((t) => { return !incompatible(payload, t.cell) })
      if (compatible.length == 0){
        let why = targets.length > 0 ? incompatible(payload, targets[0].cell) : 'No record has a "' + column.label + '" field to paste into'
        this.notify(why + ', nothing pasted', 'error')
        return
      }
      // the component's Types (a title is an Instance title, a Parallel title...), for the "as a new
      // component" choice: the copied cell's own type is the first pick
      let typeCell = Object.values(this.returnComponentCells(this.activeSession.definition.profileId, group.component)).filter((c) => { return c.kind == 'type' && c.depth == 0 })[0]
      let types = typeCell ? typeCell.options : []
      let newType = (payload.templateId && types.some((t) => { return t.id === payload.templateId })) ? payload.templateId : (typeCell && typeCell.active ? typeCell.active.id : null)
      // what the paste would touch, with every record and with the ones marked done left out
      let countsFor = (skipDone) => {
        let mine = targets.filter((t) => { return !skipDone || !t.done })
        let fits = mine.filter((t) => { return !incompatible(payload, t.cell) })
        return {
          populated: fits.filter((t) => { return t.populated }).length,
          empty: fits.filter((t) => { return !t.populated }).length,
          skipped: mine.length - fits.length,
          records: this.activeSession.rows.filter((r) => { return r.status == 'ready' && r.profile && (!skipDone || !r.done) && findComponentPts(r.profile, group.component).length > 0 }).length,
        }
      }
      let all = countsFor(false)
      let notDone = countsFor(true)
      let pref = this.preferences[this.activeSession.workflowId]
      this.columnPaste = {
        group: group,
        column: column,
        payload: payload,
        all: all,
        notDone: notDone,
        doneRecords: all.records - notDone.records,
        // the choice made the last time is the one the dialog comes up with
        skipDone: !!(pref && pref.pasteSkipDone) && all.records > notDone.records,
        types: types,
        newType: newType,
      }
    },

    /**
    * The "skip the records marked done" box of the paste down a column dialog, remembered for the workflow
    * @param {boolean} on
    * @return {void}
    */
    setColumnPasteSkipDone(on){
      if (!this.columnPaste || !this.activeSession){ return }
      this.columnPaste.skipDone = !!on
      this.setWorkflowPreference(this.activeSession.workflowId, 'pasteSkipDone', on ? true : null)
    },

    /**
    * Every cell down a column that could take a value: one per component line of each loaded record
    * @param {object} group
    * @param {object} column
    * @param {boolean} skipDone - leave out the records marked done
    * @return {array} - of {rowId, done, pt, cell, populated}, done is the record's
    */
    columnPasteTargets(group, column, skipDone = false){
      let rtLookup = useProfileStore().rtLookup
      let lookupConfig = useConfigStore().lookupConfig
      let targets = []
      for (let row of this.activeSession.rows){
        if (row.status != 'ready' || !row.profile){ continue }
        if (skipDone && row.done){ continue }
        for (let pt of findComponentPts(row.profile, group.component)){
          let cell = resolveComponentCells(pt, rtLookup, lookupConfig)[column.key]
          if (!cell || cell.kind != 'field'){ continue }
          targets.push({ rowId: row.id, done: !!row.done, pt: pt, cell: cell, populated: readCellValues(pt, cell).length > 0 })
        }
      }
      return targets
    },

    /**
    * Paste down the selected column, the way the user chose. With the dialog's "skip the records
    * marked done" box checked (columnPaste.skipDone) those records are left as they are.
    * @param {string} how - 'overwrite' (only where there is a value) | 'fill' (everywhere, over what is there) | 'add' (beside what is there)
    *   | 'new' (another one of the component on every record, of the Type picked in the dialog, holding the value)
    * @return {void}
    */
    async pasteIntoColumn(how){
      let ask = this.columnPaste
      this.columnPaste = null
      if (!ask){ return }
      let previousRow = this.activeRowId
      let previousBusy = this.busy
      this.busy = 'Pasting down the column...'
      let done = 0
      let skipped = 0
      historyGroup = short.generate()
      try {
        let profileStore = useProfileStore()
        if (how == 'new'){
          for (let row of this.activeSession.rows){
            if (row.status != 'ready' || !row.profile || findComponentPts(row.profile, ask.group.component).length == 0){ continue }
            if (ask.skipDone && row.done){ continue }
            if (!(await this.activateRow(row.id))){ continue }
            let result = await this.pasteAsNewComponent(ask.group, ask.column, ask.payload, ask.newType)
            if (result.done){ done++ } else { skipped++ }
          }
        }
        for (let target of (how == 'new') ? [] : this.columnPasteTargets(ask.group, ask.column, ask.skipDone)){
          if (incompatible(ask.payload, target.cell)){ continue }
          if (how == 'overwrite' && !target.populated){ continue }
          if (!(await this.activateRow(target.rowId))){ continue }
          let live = utilsProfile.returnPt(profileStore.activeProfile, target.cell.guid)
          if (!live){ continue }
          if (target.cell.fieldType == 'RDFTYPE'){
            profileStore.setValueRdfTypePicklist(target.cell.guid, pastedTypeUris(ask.payload, live, how == 'add'))
            done++
          } else if (writeCellNodes(live, target.cell, ask.payload, how == 'add')){
            profileStore.dataChanged()
            done++
          }
        }
        // leave the user on the record they were on
        if (previousRow && previousRow !== this.activeRowId){ await this.activateRow(previousRow) }
      } finally {
        historyGroup = null
        this.busy = previousBusy
      }
      let leftAlone = (ask.skipDone && ask.doneRecords > 0) ? ', the ' + ask.doneRecords + ' ' + (ask.doneRecords == 1 ? 'record' : 'records') + ' marked done left as ' + (ask.doneRecords == 1 ? 'it was' : 'they were') : ''
      if (how == 'new'){
        let typeLabel = (ask.types.filter((t) => { return t.id === ask.newType })[0] || {}).label
        let what = (typeLabel ? '"' + typeLabel + '"' : '"' + ask.group.component.label + '"')
        this.notify('Added a new ' + what + ' with "' + ask.payload.text + '" to ' + done + ' ' + (done == 1 ? 'record' : 'records') + (skipped > 0 ? ', ' + skipped + ' skipped ("' + ask.column.label + '" is not a field of it or takes another kind of value)' : '') + leftAlone, skipped > 0 && done == 0 ? 'error' : 'info')
      } else {
        this.notify('Pasted "' + ask.payload.text + '" into ' + done + ' ' + (done == 1 ? 'cell' : 'cells') + leftAlone, 'info')
      }
    },

    /**
    * Another one of a component on the active record, of the Type asked for, with the copied value
    * in its cell for the column: what "Paste down ... as a new component" does on each record. The
    * new component is made as a (empty) duplicate of the record's last one, switched to the Type,
    * and taken away again when the column turns out not to be a field of that Type or can't take
    * the value, so nothing empty is left behind.
    * @param {object} group
    * @param {object} column
    * @param {object} payload - from pastedPayload
    * @param {string|null} templateId - the Type for the new component (from rtLookup), null to keep the duplicate's
    * @return {object} - {done, why}
    */
    async pasteAsNewComponent(group, column, payload, templateId){
      let profileStore = useProfileStore()
      let rtLookup = profileStore.rtLookup
      let lookupConfig = useConfigStore().lookupConfig
      let pts = findComponentPts(profileStore.activeProfile, group.component)
      if (pts.length == 0){ return { done: false, why: 'the record has no "' + group.component.label + '"' } }
      let last = pts[pts.length - 1]
      let newGuid = await profileStore.duplicateComponent(last['@guid'], profileStore.returnStructureByGUID(last['@guid']))
      if (!newGuid){ return { done: false, why: 'could not add another "' + group.component.label + '"' } }
      let pt = utilsProfile.returnPt(profileStore.activeProfile, newGuid)
      if (!pt){ return { done: false, why: 'could not add another "' + group.component.label + '"' } }
      let cells = resolveComponentCells(pt, rtLookup, lookupConfig)
      let typeCell = Object.values(cells).filter((c) => { return c.kind == 'type' && c.depth == 0 })[0]
      let wanted = templateId ? rtLookup[templateId] : null
      if (typeCell && wanted && typeCell.active.id !== wanted.id && typeCell.options.some((o) => { return o.id === wanted.id })){
        profileStore.changeRefTemplate(newGuid, typeCell.propertyPath, JSON.parse(JSON.stringify(wanted)), JSON.parse(JSON.stringify(typeCell.active)))
        pt = utilsProfile.returnPt(profileStore.activeProfile, newGuid)
        cells = resolveComponentCells(pt, rtLookup, lookupConfig)
      }
      let cell = cells[column.key] || null
      let why = cell ? incompatible(payload, cell) : ('"' + column.label + '" is not a field of a new "' + group.component.label + '"')
      if (why){
        await profileStore.deleteComponent(newGuid)
        profileStore.dataChanged()
        return { done: false, why: why }
      }
      let ok
      if (cell.fieldType == 'RDFTYPE'){
        profileStore.setValueRdfTypePicklist(cell.guid, pastedTypeUris(payload, pt, false))
        ok = true
      } else {
        ok = writeCellNodes(pt, cell, payload, false)
      }
      profileStore.dataChanged()
      return ok ? { done: true, why: null } : { done: false, why: 'could not paste into the new "' + group.component.label + '"' }
    },

    isSelected(rowId, line, col){
      let s = this.selectedCell
      return !!s && s.rowId === rowId && s.line === line && s.col === col
    },

    /**
    * The profile store changed the active record
    * @return {void}
    */
    activeRowChanged(){
      if (this.ignoreChanges || restoring){ return }
      let row = this.activeRow
      if (!row || useProfileStore().activeProfile !== row.profile){ return }
      this.recordHistory(row)
      this.rowChanged(row)
    },

    /**
    * The record of a row is different now: it needs saving, and what is derived from it is stale
    * @param {object} row
    * @return {void}
    */
    rowChanged(row){
      row.dirty = true
      row.done = false
      // lets things that are derived from the record (the MARC preview) know it changed
      row.revision = (row.revision || 0) + 1
      // a test record is never saved, and must not put off the open record's save
      if (this.isTestRow(row)){ return }
      window.clearTimeout(saveTimeout)
      let rowId = row.id
      saveTimeout = window.setTimeout(() => {
        // only if it is still the active one, when the user moves to another row it is saved as part of that
        if (this.activeRowId === rowId){
          this.saveRow(rowId)
        }
      }, 2500)
    },

    /**
    * Run something with the row's record as the activeProfile then put back whatever was active.
    * The grid is locked while it runs so the user is not editing a record while the activeProfile is someone else.
    * @param {string} rowId
    * @param {function} fn
    * @param {string} label - what to show while it is running
    * @return {*} - what fn returns
    */
    withRow(rowId, fn, label = 'Working...'){
      return enqueue('op', async () => {
        let row = this.returnRow(rowId)
        if (!row || !row.profile){ return null }
        let profileStore = useProfileStore()
        let needsSwap = profileStore.activeProfile !== row.profile
        let previous = profileStore.activeProfile
        let previousBusy = this.busy
        if (needsSwap){
          this.busy = label
          profileStore.activeProfile = row.profile
        }
        try {
          return await fn(row)
        } finally {
          if (needsSwap){
            profileStore.activeProfile = previous
            this.busy = previousBusy
          }
        }
      })
    },

    /**
    * The MARC the record converts to, as text, from the same service the editor's MARC preview uses
    * @param {string} rowId
    * @return {object} - { text, version, error }
    */
    async marcPreviewRow(rowId){
      // the XML has to be built with the row active (buildXML reads the profile store), the
      // conversion itself can then run without holding the grid
      let xml = await this.withRow(rowId, async (row) => { return await utilsExport.buildXML(row.profile) }, 'Building the MARC preview...')
      if (!xml || !xml.bf2Marc){ return { text: '', version: null, error: 'Could not build the record XML' } }
      let preview
      try {
        preview = await utilsNetwork.marcPreview(xml.bf2Marc, false)
      } catch (e) {
        return { text: '', version: null, error: 'The MARC preview service could not be reached' }
      }
      // like profileStore.marcPreview, take the newest converter version that produced a record
      let versions = (Array.isArray(preview) ? preview : []).slice().sort((a, b) => { return (a.version < b.version) ? 1 : (a.version > b.version) ? -1 : 0 })
      let good = versions.filter((v) => { return v.results && v.results.stdout && v.marcRecord })[0]
      if (good){ return { text: good.marcRecord, version: good.version, error: null } }
      let bad = versions[0]
      let error = 'The MARC preview service did not return a record'
      if (bad && bad.results){ error = (typeof bad.results === 'string') ? bad.results : JSON.stringify(bad.results, null, 2) }
      return { text: '', version: (bad) ? bad.version : null, error: error }
    },

    /**
    * Run the record through the validation service (the editor's Validate), the results go on the
    * row (row.validation) and are shown under its label
    * @param {string} rowId
    * @return {void}
    */
    async validateRow(rowId){
      let row = this.returnRow(rowId)
      if (!row || row.status != 'ready'){ return }
      let revision = row.revision || 0
      row.validation = { status: 'running', revision: revision, results: [], errors: 0, warnings: 0, open: true }
      let xml = await this.withRow(rowId, async (r) => { return await utilsExport.buildXML(r.profile) }, 'Validating...')
      row = this.returnRow(rowId)
      if (!row){ return }
      if (!xml || !xml.xlmStringBasic){
        row.validation = { status: 'error', revision: revision, message: 'Could not build the record XML', results: [], errors: 0, warnings: 0, open: true }
        return
      }
      let response
      try {
        response = await utilsNetwork.validate(xml.xlmStringBasic)
      } catch (e) {
        row.validation = { status: 'error', revision: revision, message: 'The validation service could not be reached', results: [], errors: 0, warnings: 0, open: true }
        return
      }
      if (!response || response.error || !Array.isArray(response.validation)){
        let message = (response && response.error) ? (response.error.message || String(response.error)) : 'The validation service did not answer'
        row.validation = { status: 'error', revision: revision, message: message, results: [], errors: 0, warnings: 0, open: true }
        return
      }
      let results = response.validation.map(parseValidationMessage)
      // the service's "all good" line only matters when it is all there is
      if (results.length > 1){ results = results.filter((r) => { return r.level !== 'SUCCESS' }) }
      row.validation = {
        status: 'done',
        revision: revision,
        results: results,
        errors: results.filter((r) => { return r.level === 'ERROR' }).length,
        warnings: results.filter((r) => { return r.level === 'WARNING' }).length,
        open: true,
      }
    },

    /**
    * Save the row's record to the Marva backend, the same place the full editor saves to
    * @param {string} rowId
    * @return {boolean} - did it save
    */
    async saveRow(rowId){
      let row = this.returnRow(rowId)
      if (!row || !row.profile){ return false }
      row.saving = true
      let saved = false
      try {
        saved = await this.withRow(rowId, async (row) => {
          let xml = await utilsExport.buildXML(row.profile)
          if (!xml || !xml.xlmStringBasic){ return false }
          // nothing to save to in the test env
          if (useProfileStore().isTestEnv()){ return false }
          return await utilsNetwork.saveRecord(xml.xlmStringBasic, row.profile.eId)
        }, 'Saving...')
      } catch (e) {
        console.error('Workflows: could not save', rowId, e)
      }
      row = this.returnRow(rowId)
      if (row){
        row.saving = false
        // in the test env it is never saved, but don't keep trying
        if (saved || useProfileStore().isTestEnv()){
          row.dirty = false
        }
        // a new blank record starts without a title or LCCN, its label picks them up as they are typed in
        let relabeled = false
        if (row.newRecord && row.profile){
          let summary = recordSummary(row.profile)
          let label = summary.title || 'New record'
          relabeled = (label !== row.label || summary.lccn !== row.lccn)
          row.label = label
          row.lccn = summary.lccn
        }
        if (saved && !row.saved){
          row.saved = true
          this.persistSession()
        } else if (relabeled){
          this.persistSession()
        }
      }
      return !!saved
    },

    // ---------------------------------------------------------------- row actions

    isStaging(){
      let urls = useConfigStore().returnUrls
      return urls.env == 'staging' || urls.dev == true
    },

    canPost(){
      if (!useConfigStore().returnUrls.displayLCOnlyFeatures){
        alert("Sorry you cannot post in this Marva environment")
        return false
      }
      if (this.isStaging()){
        return confirm('This is Marva STAGING. It should not be used for Production work. Do you want to continue?')
      }
      return true
    },

    /**
    * Post the row's record, the same publish the full editor does
    * @param {string} rowId
    * @param {boolean} confirmed - the user has already been asked the staging question (post all)
    * @return {boolean} - did it post
    */
    async postRow(rowId, confirmed = false){
      let row = this.returnRow(rowId)
      if (!row || row.status != 'ready' || row.posting){ return false }
      if (!confirmed && !this.canPost()){ return false }

      row.posting = true
      let results = null
      let pageTitle = document.title
      try {
        results = await this.withRow(rowId, async () => {
          return await useProfileStore().publishRecord()
        }, 'Posting ' + (row.label || row.scanned || '') + '...')
      } catch (e) {
        console.error('Workflows: error posting', rowId, e)
        results = { status: false, msg: (e && e.message) ? e.message : String(e) }
      }
      // publishRecord renames the page for the full editor
      document.title = pageTitle

      row = this.returnRow(rowId)
      if (!row){ return false }
      row.posting = false
      if (results && results.status){
        row.posted = true
        row.postedTimestamp = Date.now()
        row.dirty = false
        // publishRecord saves the record as part of posting, unless it is the test env
        if (!useProfileStore().isTestEnv()){ row.saved = true }
        row.postFailed = false
        this.persistSession()
        return true
      }
      row.posted = false
      row.postFailed = true
      this.postError = { rowId: rowId, label: row.label || row.scanned, msg: (results && results.msg) ? results.msg : 'Unknown error' }
      return false
    },

    /**
    * Post every record in the session that is loaded and not posted yet, one after the other
    * @return {void}
    */
    async postAll(){
      if (!this.activeSession){ return }
      let rows = this.activeSession.rows.filter((r) => { return r.status == 'ready' && !r.posted })
      if (rows.length == 0){
        this.notify('Nothing to post.', 'info')
        return
      }
      if (!confirm('Post ' + rows.length + ' record' + (rows.length == 1 ? '' : 's') + '?')){ return }
      if (!this.canPost()){ return }

      let posted = 0
      for (let row of rows){
        if (await this.postRow(row.id, true)){
          posted++
        } else {
          // stop at the first one that fails so the error can be looked at
          break
        }
      }
      this.notify('Posted ' + posted + ' of ' + rows.length + ' records.', (posted == rows.length) ? 'info' : 'error')
    },

    /**
    * The URL to the row's record in LCAP, same as the full editor's Open in LCAP
    * @param {string} rowId
    * @return {string|null}
    */
    returnLcapUrl(rowId){
      let row = this.returnRow(rowId)
      if (!row || !row.profile){ return null }
      let base = useConfigStore().returnUrls.lcap
      if (!base){ return null }
      for (let rt in row.profile.rt){
        let uri = row.profile.rt[rt].URI
        if (uri){
          return base + uri.split("/")[uri.split('/').length - 1]
        }
        break
      }
      return null
    },

    openLcap(rowId, confirmed = false){
      let url = this.returnLcapUrl(rowId)
      if (!url){
        this.notify('Open in LCAP is not available in this Marva environment.', 'error')
        return false
      }
      if (!confirmed && this.isStaging() && !confirm('This is Marva STAGING. It should not be used for Production work. Do you want to continue?')){ return false }
      window.open(url)
      return true
    },

    openAllLcap(){
      if (!this.activeSession){ return }
      let rows = this.activeSession.rows.filter((r) => { return r.status == 'ready' })
      if (rows.length == 0){ return }
      if (!confirm('Open ' + rows.length + ' record' + (rows.length == 1 ? '' : 's') + ' in LCAP? Each one opens in its own tab, your browser may ask to allow the popups.')){ return }
      if (this.isStaging() && !confirm('This is Marva STAGING. It should not be used for Production work. Do you want to continue?')){ return }
      for (let row of rows){
        if (!this.openLcap(row.id, true)){ break }
      }
    },

    /**
    * Get the row ready to be opened in the full editor, it has to be saved to the backend to be loaded there
    * @param {string} rowId
    * @return {string|null} - the eId to open
    */
    async prepareForFullEditor(rowId){
      let row = this.returnRow(rowId)
      if (!row || !row.profile){ return null }
      if (useProfileStore().isTestEnv()){
        this.notify('Records are not saved in the test environment so it can not be opened in the full editor.', 'error')
        return null
      }
      if (row.dirty || !row.saved){
        if (!(await this.saveRow(rowId))){
          this.notify('Could not save the record to open it in the full editor.', 'error')
          return null
        }
      }
      return row.eId
    },

    async deriveRecord(rowId){
      let profileStore = useProfileStore()
      let row = this.returnRow(rowId)
      let targetProfile = row.profile

      let newId = await profileStore.deriveNew(false, targetProfile)
      console.info("newId: ", newId)
      // what to do with the new ID?
      // workflows can only pull from BFDB?
      alert(`Derived record: ${newId}. TODO: connect the pieces.` )

      return null
    }

  },
})


/**
* Find the profile that has the starting point's instance rt in it
* @param {string} profileId - lc:RT:bf2:Monograph:Instance
* @return {object|null} - the profile from the profile store, do not modify it
*/
/**
* The admin metadata template, if the loaded profiles have one
* @return {string|null}
*/
function adminMetadataTemplate(){
  let profileStore = useProfileStore()
  let id = profileStore.resolveTemplateId(ADMIN_METADATA_TEMPLATE)
  return profileStore.rtLookup[id] ? id : null
}

/**
* The blank component of the profile that a workflow component refers to, what the columns are worked out from
* @param {object} baseProfile
* @param {object} component - {rt, id}
* @return {object|null} - the pt
*/
function findComponentTemplate(baseProfile, component){
  if (component.id === ADMIN_METADATA_COMPONENT_ID){
    let templateId = adminMetadataTemplate()
    return templateId ? adminMetadataPt(templateId) : null
  }
  let rtId = findRtId(baseProfile, component.rt)
  if (!rtId || !baseProfile.rt[rtId].pt[component.id]){ return null }
  return baseProfile.rt[rtId].pt[component.id]
}

/**
* The components of a session with the columns each one spreads out into (the columnGroups getter,
* for the open sheet or the builder's test session)
* @param {object|null} session
* @return {array} - of {component, key, hidden, columns, allColumns}
*/
function columnGroupsFor(session){
  if (!session){ return [] }
  let profileStore = useProfileStore()
  let lookupConfig = useConfigStore().lookupConfig
  let baseProfile = findBaseProfile(session.definition.profileId)
  if (!baseProfile){ return [] }

  let groups = []
  for (let component of session.definition.components){
    let key = component.rt + '|' + component.id
    let pt = findComponentTemplate(baseProfile, component)
    if (!pt){ continue }
    let allColumns = expandComponentColumns(pt, profileStore.rtLookup, lookupConfig)
    let hiddenColumns = component.hiddenColumns || []
    groups.push({
      component: component,
      key: key,
      hidden: (session.hiddenComponents || []).includes(key),
      allColumns: allColumns,
      columns: allColumns.filter((c) => { return !hiddenColumns.includes(c.key) }),
    })
  }
  return groups
}

function findBaseProfile(profileId){
  let profiles = useProfileStore().profiles
  let found = null
  for (let key in profiles){
    if (profiles[key].rtOrder && profiles[key].rtOrder.indexOf(profileId) > -1){
      found = profiles[key]
    }
  }
  return found
}

function newRow(scanned){
  return {
    id: 'r-' + short.generate(),
    scanned: scanned || '',
    // searching, choosing, creating (a new blank record waiting to be made), loading, ready, error
    status: 'loading',
    error: null,
    sourceUrl: null,
    eId: null,
    label: null,
    lccn: null,
    profile: null,
    done: false,
    posted: false,
    postedTimestamp: null,
    postFailed: false,
    posting: false,
    // has edits that are not saved to the backend yet
    dirty: false,
    // has it ever been saved to the backend
    saved: false,
    saving: false,
    flash: false,
    // bumped on every edit, for things derived from the record (the MARC preview)
    revision: 0,
    // the CIP lookup: null, or { status: loading|ready|none|error, suggested, source, dismissed, message }, not stored
    enrichment: null,
    // what the CIP auto replacements changed: lineKey -> { ptGuid, before, beforeType, cells: {colKey: {old, new}} }, not stored
    replaced: {},
    // what the workflow's graph did to the record: [{nodeId, title, message, level}], not stored
    graphLog: [],
    // a record put back after the graph dropped it is not run through the graph again
    skipGraph: false,
    // a new blank (origbf) record made on the sheet (addNewRecords) rather than loaded from somewhere,
    // and the record id (001) the backend gave for it
    newRecord: false,
    marva001: null,
  }
}
