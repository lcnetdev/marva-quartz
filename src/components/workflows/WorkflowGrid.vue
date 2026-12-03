<template>
  <div
    ref="viewport"
    :class="['wf-viewport', {'wf-panning': panning}]"
    @mousedown="mouseDown"
    @wheel="wheel"
    @contextmenu.prevent
  >
    <div class="wf-canvas" :style="canvasStyle">
      <table class="wf-table" :style="{ width: tableWidth + 'px' }">
        <colgroup>
          <col :style="{ width: recordWidth + 'px' }" />
          <template v-for="group in visibleGroups" :key="group.key">
            <col v-for="column in group.columns" :key="group.key + column.key" :style="{ width: columnWidth(group, column) + 'px' }" />
          </template>
        </colgroup>

        <thead>
          <tr>
            <th rowspan="2" class="wf-head wf-head-record wf-stick-top wf-stick-left">
              Record
              <span class="wf-col-resize" title="Drag to resize, double click to reset" @mousedown.stop.prevent="startResize($event, RECORD_COLUMN, recordWidth)" @dblclick.stop="workflowStore.setColumnWidth(RECORD_COLUMN, null)"></span>
            </th>
            <th v-for="group in visibleGroups" :key="group.key" :colspan="group.columns.length" :class="['wf-head', 'wf-head-group', 'wf-stick-top', 'wf-head-' + group.component.rt.toLowerCase()]">
              <span class="wf-head-rt">{{ group.component.rt }}</span>
              <span class="wf-head-group-label">{{ group.component.label }}</span>
              <button class="wf-head-hide" title="Hide these fields" @click.stop="workflowStore.toggleComponent(group.key)"><span class="material-icons">visibility_off</span></button>
            </th>
          </tr>
          <tr>
            <template v-for="group in visibleGroups" :key="group.key">
              <th v-for="(column, colIdx) in group.columns" :key="group.key + column.key" :class="['wf-head', 'wf-head-field', 'wf-stick-top', {'wf-cell-group-start': colIdx == 0, 'wf-head-selected': workflowStore.isColumnSelected(group.key, column.key)}]" :title="column.label + (columnHint(group.allColumns, column) ? ' (' + columnHint(group.allColumns, column) + ')' : '') + '\nClick to select the column, a copied cell can then be pasted down it'" @click="headerClick(group, column)">
                {{ column.label }}<span v-if="columnHint(group.allColumns, column)" class="wf-head-hint">{{ columnHint(group.allColumns, column) }}</span>
                <span class="wf-col-resize" title="Drag to resize, double click to reset" @mousedown.stop.prevent="startResize($event, widthKey(group, column), columnWidth(group, column))" @dblclick.stop="workflowStore.setColumnWidth(widthKey(group, column), null)"></span>
              </th>
            </template>
          </tr>
        </thead>

        <WorkflowRecord
          v-for="(row, idx) in rows"
          :key="row.id"
          :row="row"
          :index="idx"
          :visibleGroups="visibleGroups"
          :columnCount="columnCount"
        />
      </table>
    </div>

    <!-- a preference, the sheet can also be moved left and right with a scroll bar -->
    <WorkflowScrollbar v-if="showScrollbar" :offset="-x" :max="scrollMax" :view="viewWidth" @scroll="scrollTo" />

    <div v-if="rows.length == 0" class="wf-empty">
      <span class="material-icons">qr_code_scanner</span>
      <div>Scan a LCCN, ISBN or item barcode to add a record.</div>
    </div>

    <div v-if="workflowStore.busy" class="wf-busy">
      <div>{{ workflowStore.busy }}</div>
    </div>

    <!-- a copied cell was pasted onto a selected column: how should it go down the column -->
    <div v-if="columnPaste" class="wf-dialog-overlay" @mousedown.stop @click.self="workflowStore.columnPaste = null">
      <div class="wf-dialog wf-column-paste" @mousedown.stop>
        <h2>Paste down "{{ columnPaste.column.label }}"</h2>
        <p>
          Pasting <strong class="wf-column-paste-value">{{ columnPaste.payload.text }}</strong> into the
          {{ columnPaste.group.component.label }} &rsaquo; {{ columnPaste.column.label }} of every record{{ columnPaste.skipDone ? ' that is not marked done' : '' }}:
          {{ pasteCounts.populated }} {{ pasteCounts.populated == 1 ? 'cell has' : 'cells have' }} a value,
          {{ pasteCounts.empty }} {{ pasteCounts.empty == 1 ? 'is' : 'are' }} empty<template v-if="pasteCounts.skipped > 0">,
          {{ pasteCounts.skipped }} {{ pasteCounts.skipped == 1 ? 'takes' : 'take' }} another kind of value and will be skipped</template>.
        </p>
        <!-- applies to whichever way of pasting is picked below -->
        <label class="wf-options-check wf-column-paste-skip" :title="columnPaste.doneRecords == 0 ? 'No record with this field is marked done' : 'The records marked done keep what they have, whichever way of pasting is picked. Remembered for this workflow.'">
          <input type="checkbox" :checked="columnPaste.skipDone" :disabled="columnPaste.doneRecords == 0" @change="workflowStore.setColumnPasteSkipDone($event.target.checked)" />
          Skip the records marked done <span class="wf-column-paste-skip-count">({{ columnPaste.doneRecords }} of {{ columnPaste.all.records }})</span>
        </label>
        <div class="wf-column-paste-choices">
          <button class="wf-button" @click="workflowStore.pasteIntoColumn('overwrite')" :disabled="pasteCounts.populated == 0">
            <strong>Overwrite the values</strong>
            <span>Replace what the {{ pasteCounts.populated }} populated {{ pasteCounts.populated == 1 ? 'cell has' : 'cells have' }}, leave the empty ones empty</span>
          </button>
          <button class="wf-button" @click="workflowStore.pasteIntoColumn('fill')" :disabled="pasteCounts.populated + pasteCounts.empty == 0">
            <strong>Overwrite if present, otherwise add</strong>
            <span>Every record{{ columnPaste.skipDone ? ' that is not done' : '' }} ends up with the pasted value</span>
          </button>
          <button class="wf-button" @click="workflowStore.pasteIntoColumn('add')" :disabled="pasteCounts.populated + pasteCounts.empty == 0">
            <strong>Add alongside the existing values</strong>
            <span>The pasted value goes in next to what is there</span>
          </button>
          <!-- the value came from another component (a parallel title copied onto the instance titles): another one of the component on every record -->
          <button class="wf-button" @click="workflowStore.pasteIntoColumn('new')" :disabled="pasteCounts.records == 0">
            <strong>As a new component</strong>
            <span>Each of the {{ pasteCounts.records }} {{ pasteCounts.records == 1 ? 'record' : 'records' }} gets another "{{ columnPaste.group.component.label }}" holding the pasted value, the ones there stay as they are</span>
          </button>
          <label v-if="columnPaste.types.length > 1" class="wf-column-paste-type">
            <span>Type of the new component</span>
            <select v-model="columnPaste.newType">
              <option v-for="t in columnPaste.types" :key="t.id" :value="t.id">{{ t.label }}</option>
            </select>
          </label>
        </div>
        <div class="wf-dialog-buttons">
          <button @click="workflowStore.columnPaste = null">Cancel</button>
        </div>
      </div>
    </div>
  </div>
</template>

<script>
import { mapStores } from 'pinia'
import { useWorkflowStore } from '@/stores/workflow'
import { usePreferenceStore } from '@/stores/preference'

import sheetKeyboard from "@/components/workflows/sheetKeyboard";
import cellMarks from "@/components/workflows/cellMarks";
import WorkflowRecord from "@/components/workflows/WorkflowRecord.vue";
import WorkflowScrollbar from "@/components/workflows/WorkflowScrollbar.vue";
import { countRecordLines, columnHint } from '@/lib/workflows/fields'

const MIN_SCALE = 0.3
const MAX_SCALE = 2
const MIN_COLUMN_WIDTH = 50
// how many lines page up / page down move the selection
const PAGE_LINES = 10
// the key the width of the frozen record column is remembered under
const RECORD_COLUMN = '@record'
// how much empty space can be dragged into view past the end of the sheet
const PAN_MARGIN = 120
// how long after the sheet's contents change the columns are fitted to them (fitColumnsToText)
const FIT_DELAY = 150
// a fitted column is never narrower than this
const MIN_FIT_WIDTH = 60
// a column is not made narrower for a difference this small, see fitColumnsToText
const FIT_SLACK = 3
// room in a header beside its text, for the handle its edge is dragged by
const HEAD_SPARE = 8

export default {
  name: "WorkflowGrid",
  // enter / typing / delete / escape on the selected cell, the moving around is navigationKey below.
  // cellMarks tells each cell if it is the selected one
  mixins: [sheetKeyboard, cellMarks],
  components: { WorkflowRecord, WorkflowScrollbar },
  emits: ['scale'],
  provide(){
    return {
      wfGridWasPanning: () => { return this.wasPanning },
    }
  },
  data(){
    return {
      // where the sheet is, like a map it gets dragged around and zoomed
      x: 0,
      y: 0,
      scale: 1,

      panning: false,
      // true for the click that comes right after dragging the sheet, so it doesn't open a cell
      wasPanning: false,
      dragStart: null,

      // the column edge being dragged {key, mouseX, width}
      resizing: null,
      RECORD_COLUMN: RECORD_COLUMN,

      // the view and the table as last measured (see measure), for the scroll bar
      viewWidth: 0,
      drawnTableWidth: 0,

      // the width each column needs to show its values in full (fitColumnsToText), by group key | column key.
      // Worked out from what is on the sheet, not saved. A width the person set (workflowStore.columnWidths) comes first
      fittedWidths: {},

      widths: {
        // wide enough for the record's buttons to take two lines under its title
        record: 250,
        type: 150,
        field: 240,
      },
    }
  },
  computed: {
    ...mapStores(useWorkflowStore, usePreferenceStore),

    showScrollbar(){
      return !!this.preferenceStore.returnValue('--b-workflows-scrollbar')
    },

    // what the scroll bar covers at the bottom of the view: its size and the line above it
    scrollbarHeight(){
      if (!this.showScrollbar){ return 0 }
      return (parseFloat(this.preferenceStore.returnValue('--n-workflows-scrollbar-size', true)) || 0) + 1
    },

    // the preference: columns are made as wide as their values
    fitColumns(){
      return !!this.preferenceStore.returnValue('--b-workflows-fit-columns')
    },

    // text wider than this is very long (a summary), a column is not widened for it
    fitMax(){
      let max = parseFloat(this.preferenceStore.returnValue('--n-workflows-fit-columns-max', true))
      return isNaN(max) ? 800 : max
    },

    // how far the sheet can be moved to the left, the same limit moveTo keeps it to
    scrollMax(){
      return Math.max(0, this.drawnTableWidth * this.scale + PAN_MARGIN - this.viewWidth)
    },

    rows(){
      return (this.workflowStore.activeSession) ? this.workflowStore.activeSession.rows : []
    },

    visibleGroups(){
      return this.workflowStore.columnGroups.filter((g) => { return !g.hidden && g.columns.length > 0 })
    },

    columnCount(){
      return this.visibleGroups.reduce((total, g) => { return total + g.columns.length }, 0)
    },

    columnPaste(){
      return this.workflowStore.columnPaste
    },

    // what the paste would touch: every record, or without the ones marked done when that box is checked
    pasteCounts(){
      return this.columnPaste.skipDone ? this.columnPaste.notDone : this.columnPaste.all
    },

    recordWidth(){
      return this.workflowStore.columnWidths[RECORD_COLUMN] || this.widths.record
    },

    tableWidth(){
      let width = this.recordWidth
      for (let group of this.visibleGroups){
        for (let column of group.columns){
          width += this.columnWidth(group, column)
        }
      }
      return width
    },

    canvasStyle(){
      return {
        transform: `translate(${this.x}px, ${this.y}px) scale(${this.scale})`,
        // how far the frozen header row / record column have to be pushed back to stay in view
        '--wf-stick-x': (Math.max(0, -this.x) / this.scale) + 'px',
        '--wf-stick-y': (Math.max(0, -this.y) / this.scale) + 'px',
      }
    },
  },
  watch: {
    scale(newVal){
      this.$emit('scale', newVal)
    },
    // the store selects a cell when a record comes in, bring it into view like a keyboard move would.
    // Not when the grid's own select() made the change, that one pans itself (with an alignment)
    'workflowStore.selectedCell'(newVal){
      // the cell that was selected showed its text wrapped, it can be measured now
      this.scheduleFit()
      if (this.selectingHere){ this.selectingHere = false; return }
      if (newVal){ this.$nextTick(() => { this.scrollSelectedIntoView() }) }
    },
    // a cell was closed: what was typed into it may need more room
    'workflowStore.editingCell'(newVal){
      if (!newVal){ this.scheduleFit() }
    },
    // another sheet, the widths were for the last one's records
    'workflowStore.activeSession.id'(){ this.refitColumns() },
    fitColumns(){ this.refitColumns() },
    fitMax(){ this.refitColumns() },
    // a column the person had resized was reset (double click on its edge): it is fitted like the others again
    'workflowStore.columnWidths': { deep: true, handler(){ this.scheduleFit() } },
  },
  methods: {
    columnHint: columnHint,

    /**
    * A width is remembered for the kind of column (the component + the field in it) not for this
    * one sheet, so the same column is that wide in any workflow it is used in
    */
    widthKey(group, column){
      return group.component.id + '|' + column.key
    },

    // ------------------------------------------------------------ keyboard movement of the selected cell

    /**
    * Every line of the sheet that can be selected, in order
    * @return {array} - of {rowId, line}
    */
    selectableLines(){
      let lines = []
      // the lines as drawn: the record's own, plus any WorldCat ghost lines under them (and a preference can
      // hide lines). The note row and the rows the shelflisting tools open in are not lines. This runs on
      // every key, so the table is gone over once: its records and their rows are its own children
      let drawn = {}
      let table = this.$refs.viewport ? this.$refs.viewport.querySelector('.wf-table') : null
      for (let tbody of (table ? table.tBodies : [])){
        let count = 0
        for (let tr of tbody.rows){
          if (!tr.classList.contains('wf-note-line') && !tr.classList.contains('wf-shelflist-line')){ count++ }
        }
        drawn[tbody.dataset.rowId] = count
      }
      let components = null
      for (let row of this.rows){
        if (row.status != 'ready' || !row.profile){ continue }
        let count = drawn[row.id]
        // not drawn yet: the lines the record has
        if (count === undefined){
          if (!components){ components = this.visibleGroups.map((g) => { return g.component }) }
          count = countRecordLines(row.profile, components)
        }
        for (let line = 0; line < count; line++){
          lines.push({ rowId: row.id, line: line })
        }
      }
      return lines
    },

    /**
    * The keys that move the selection around the sheet
    * @return {boolean} - was the key taken
    */
    navigationKey(event){
      let ws = this.workflowStore
      let lines = this.selectableLines()
      // nothing to move around on an empty sheet
      if (lines.length == 0){ return true }

      let sel = ws.selectedCell
      let index = sel ? lines.findIndex((l) => { return l.rowId === sel.rowId && l.line === sel.line }) : -1
      let col = sel ? sel.col : 0

      // nothing selected yet (or it went away), the arrow keys start at the top
      if (index == -1){
        if (['ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight', 'PageUp', 'PageDown', 'Home', 'End'].includes(event.key)){
          event.preventDefault()
          this.select(lines[0], 0)
        }
        return true
      }

      let lastCol = this.columnCount - 1
      let withModifier = event.ctrlKey || event.metaKey

      switch (event.key){
        case 'ArrowUp':
          event.preventDefault()
          this.select(lines[Math.max(0, index - 1)], col)
          return true
        case 'ArrowDown':
          event.preventDefault()
          this.select(lines[Math.min(lines.length - 1, index + 1)], col)
          return true
        case 'ArrowLeft':
          event.preventDefault()
          this.select(lines[index], Math.max(0, col - 1))
          return true
        case 'ArrowRight':
          event.preventDefault()
          this.select(lines[index], Math.min(lastCol, col + 1))
          return true
        case 'Tab':
          event.preventDefault()
          if (event.shiftKey){
            if (col > 0){ this.select(lines[index], col - 1) }
            else if (index > 0){ this.select(lines[index - 1], lastCol) }
          } else {
            if (col < lastCol){ this.select(lines[index], col + 1) }
            else if (index < lines.length - 1){ this.select(lines[index + 1], 0) }
          }
          return true
        case 'PageUp':
          event.preventDefault()
          this.select(lines[Math.max(0, index - PAGE_LINES)], col)
          return true
        case 'PageDown':
          event.preventDefault()
          this.select(lines[Math.min(lines.length - 1, index + PAGE_LINES)], col)
          return true
        case 'Home':
          event.preventDefault()
          // ctrl + home goes to the very first cell
          this.select(withModifier ? lines[0] : lines[index], 0, 'start')
          return true
        case 'End':
          event.preventDefault()
          // the last cell of the row, with the end of the sheet brought into view
          this.select(withModifier ? lines[lines.length - 1] : lines[index], lastCol, 'end')
          return true
        // w / s jump a whole record up / down, to its first line, staying in the same column
        case 'w':
        case 's': {
          if (withModifier || event.altKey){ return false }
          event.preventDefault()
          let current = lines[index].rowId
          let target = null
          if (event.key === 'w'){
            // the first line of the record before this one (or of this one when not on its first line)
            let firstOfThis = lines.findIndex((l) => { return l.rowId === current })
            if (firstOfThis < index){
              target = firstOfThis
            } else {
              for (let i = index - 1; i >= 0; i--){
                if (lines[i].rowId !== current){ target = lines.findIndex((l) => { return l.rowId === lines[i].rowId }); break }
              }
            }
          } else {
            for (let i = index + 1; i < lines.length; i++){
              if (lines[i].rowId !== current){ target = i; break }
            }
          }
          if (target !== null){ this.select(lines[target], col) }
          return true
        }
        // a / d jump a whole component (group of columns) left / right on the same row
        case 'a':
        case 'd': {
          if (withModifier || event.altKey){ return false }
          event.preventDefault()
          let starts = this.groupStarts()
          // the group lands at the left of the view so the whole component can be read
          if (event.key === 'a'){
            // to the start of this group, or of the one before when already at its start
            let before = starts.filter((c) => { return c < col })
            this.select(lines[index], (before.length > 0) ? before[before.length - 1] : 0, 'left')
          } else {
            let after = starts.filter((c) => { return c > col })
            if (after.length > 0){
              this.select(lines[index], after[0], 'left')
            } else {
              this.select(lines[index], lastCol, 'end')
            }
          }
          return true
        }
      }
      return false
    },

    /**
    * The column position each visible component's first column is at
    * @return {array} - of column indexes
    */
    groupStarts(){
      let starts = []
      let offset = 0
      for (let group of this.visibleGroups){
        starts.push(offset)
        offset += group.columns.length
      }
      return starts
    },

    /**
    * @param {object} line - from selectableLines
    * @param {number} col
    * @param {string|null} align - how to pan: null just keeps the cell in view, 'left' puts the cell at the
    *   left edge of the view, 'start' pans to the start of the sheet, 'end' brings the end of the row (its action buttons) into view
    */
    select(line, col, align = null){
      if (!line){ return }
      // the watcher on selectedCell leaves the panning to us
      this.selectingHere = !this.workflowStore.isSelected(line.rowId, line.line, col)
      this.workflowStore.selectCell(line.rowId, line.line, col)
      this.$nextTick(() => { this.scrollSelectedIntoView(align) })
    },

    /**
    * Move the sheet so the selected cell is in view, past the frozen header and record column
    */
    scrollSelectedIntoView(align = null){
      let td = this.selectedCellElement()
      let viewport = this.$refs.viewport
      if (!td || !viewport){ return }
      let cell = td.getBoundingClientRect()
      let view = viewport.getBoundingClientRect()
      // the header and record column are frozen by translating their cells (not the thead), so
      // measure a cell to find where they really are on screen
      let recordColumn = viewport.querySelector('th.wf-head-record')
      let top = recordColumn ? recordColumn.getBoundingClientRect().bottom : view.top
      let left = recordColumn ? recordColumn.getBoundingClientRect().right : view.left

      let x = this.x
      let y = this.y
      if (align === 'start'){
        x = 0
      } else if (align === 'left'){
        x += left - cell.left
      } else if (align === 'end'){
        // the row's action buttons sit after the last column, show up to the end of the table
        let table = viewport.querySelector('.wf-table').getBoundingClientRect()
        x += view.right - table.right
      } else if (cell.left < left){ x += left - cell.left }
      else if (cell.right > view.right){ x -= Math.min(cell.right - view.right, cell.left - left) }
      // the scroll bar lies over the bottom of the view, a cell behind it is not in view
      let bottom = view.bottom - this.scrollbarHeight
      if (cell.top < top){ y += top - cell.top }
      else if (cell.bottom > bottom){ y -= Math.min(cell.bottom - bottom, cell.top - top) }
      if (x !== this.x || y !== this.y){
        this.moveTo(x, y)
      }
    },

    columnWidth(group, column){
      let key = this.widthKey(group, column)
      let remembered = this.workflowStore.columnWidths[key]
      let usual = (column.kind == 'type') ? this.widths.type : this.widths.field
      if (!this.fitColumns){ return remembered || usual }
      // a width the person set by hand is theirs, wider or narrower than the text
      if (remembered && this.workflowStore.isOwnColumnWidth(key)){ return remembered }
      // otherwise the column is as wide as its values and its header need (fitColumnsToText), the usual width until
      // that is known. A width remembered from before columns were fitted (set to get at a value, or just left as
      // it was) says nothing about what is in the column now and is not used
      return this.fittedWidths[group.key + '|' + column.key] || usual
    },

    /**
    * Does the column keep the width it has whatever is in it: one the person resized
    */
    hasOwnWidth(group, column){
      let key = this.widthKey(group, column)
      return !!this.workflowStore.columnWidths[key] && this.workflowStore.isOwnColumnWidth(key)
    },

    // ------------------------------------------------------------ columns as wide as their values

    /**
    * Fit the columns a moment from now, once whatever is changing the sheet has settled
    */
    scheduleFit(){
      if (!this.fitColumns){ return }
      window.clearTimeout(this.fitTimer)
      this.fitTimer = window.setTimeout(() => { this.fitColumnsToText() }, FIT_DELAY)
    },

    /**
    * Start over: the columns are fitted to what is on the sheet now
    */
    refitColumns(){
      this.fittedWidths = {}
      this.$nextTick(() => { this.scheduleFit() })
    },

    /**
    * How wide a piece of text is in the font of an element
    * @param {string} text
    * @param {Element} el - the element whose font to measure in
    * @return {number} - pixels
    */
    textWidth(text, el){
      if (!this.fitCanvas){ this.fitCanvas = document.createElement('canvas').getContext('2d') }
      if (!this.fitCanvas){ return 0 }
      this.fitCanvas.font = window.getComputedStyle(el).font
      return Math.ceil(this.fitCanvas.measureText(String(text || '')).width)
    },

    /**
    * Make each column as wide as what is in it (the "Fit columns to their text" preference): wide
    * enough that a value does not have to be found behind "..." by widening its column, and no
    * wider than its values and its header need.
    *
    * The cells are measured as drawn. A column is as wide as the widest of
    *  - its values: the text, what follows it on the line (language, status icon) and what is around
    *    the line (the cell's padding, a button at its side)
    *  - its header
    *  - the usual width, when it has text that is very long (wider than the "Longest text a column
    *    is fitted to" preference: a summary, a contents note, left cut short and not counted above)
    *    or a WorldCat suggestion (those are boxes with buttons, they need room)
    * A column the person resized keeps their width (workflowStore.isOwnColumnWidth: resized since
    * columns are fitted, an older remembered width does not count).
    *
    * Run (scheduleFit) whenever the contents of the table change: records coming in, edits, undo,
    * labels that are looked up after the cell is drawn.
    */
    fitColumnsToText(){
      let viewport = this.$refs.viewport
      if (!viewport || !this.fitColumns){ return }
      // what is typed changes the open cell only, the columns are fitted when it is closed
      if (this.workflowStore.editingCell){ return }
      // the sheet is drawn zoomed, what is measured on screen is that much larger or smaller
      let scale = this.scale || 1

      // the columns by position, the way the cells are numbered (data-col)
      let columns = []
      let groups = []
      for (let group of this.visibleGroups){
        let entry = { columns: [] }
        groups.push(entry)
        for (let column of group.columns){
          let col = {
            key: group.key + '|' + column.key,
            usual: (column.kind == 'type') ? this.widths.type : this.widths.field,
            // the person's own width is left alone
            fixed: this.hasOwnWidth(group, column),
            own: this.columnWidth(group, column),
            need: 0,
            roomy: false,
          }
          columns.push(col)
          entry.columns.push(col)
        }
      }
      let max = this.fitMax
      // a cell needs this much: width is the whole column, text is the part of it that could be cut short
      let need = (td, width, text) => {
        let col = columns[td.dataset.col]
        if (!col || col.fixed){ return }
        // very long: left cut short, the column is at least its usual width so a fair part of it shows
        if (text > max){ col.roomy = true; return }
        if (width > col.need){ col.need = width }
      }

      // the values: the text is what is cut short, the language and the status icon after it stay in view
      for (let el of viewport.querySelectorAll('td.wf-cell .wf-value-text')){
        let td = el.closest('td')
        let line = el.parentElement
        // the selected cell shows its text wrapped over lines, measure it as one line
        let text = td.classList.contains('wf-cell-selected') ? this.textWidth(el.textContent, el) : el.scrollWidth
        let last = line.lastElementChild
        let beside = (last && last !== el) ? Math.max(0, (last.getBoundingClientRect().right - el.getBoundingClientRect().right) / scale) : 0
        need(td, text + beside + (td.offsetWidth - line.clientWidth), text)
      }

      // a WorldCat suggestion or offer in a cell is a box with buttons, the column keeps its usual width for it
      for (let el of viewport.querySelectorAll('td.wf-cell .wf-suggest, td.wf-cell .wf-ghost-actions')){
        let col = columns[el.closest('td').dataset.col]
        if (col){ col.roomy = true }
      }

      // the Type columns: a list (cut short by the browser, without "..."), or plain text when there is no choice
      let padding = null
      for (let td of viewport.querySelectorAll('td.wf-cell-type')){
        let select = td.querySelector('select.wf-type-select')
        if (select){
          let option = select.options[select.selectedIndex]
          if (option){
            let text = this.textWidth(option.text, select)
            need(td, text + this.selectChrome(select) + (td.offsetWidth - select.offsetWidth), text)
          }
          continue
        }
        let span = td.querySelector(':scope > span')
        if (!span){ continue }
        if (padding === null){
          let style = window.getComputedStyle(td)
          padding = (parseFloat(style.paddingLeft) || 0) + (parseFloat(style.paddingRight) || 0)
        }
        let text = this.textWidth(span.textContent, span)
        need(td, text + padding + (td.offsetWidth - td.clientWidth), text)
      }

      // the headers: a column is not made too narrow to read what it is
      let heads = viewport.querySelectorAll('thead tr:nth-child(2) th')
      let headPadding = null
      let range = document.createRange()
      heads.forEach((th, position) => {
        let col = columns[position]
        if (!col || col.fixed){ return }
        if (headPadding === null){
          let style = window.getComputedStyle(th)
          headPadding = (parseFloat(style.paddingLeft) || 0) + (parseFloat(style.paddingRight) || 0)
        }
        // the label is the text at the start, a hint (which template the field belongs to) can follow it
        let label = Array.from(th.childNodes).filter((n) => { return n.nodeType === Node.TEXT_NODE && n.textContent.trim() !== '' })[0]
        if (!label){ return }
        range.selectNodeContents(label)
        let rect = range.getBoundingClientRect()
        let hint = th.querySelector('.wf-head-hint')
        let right = hint ? hint.getBoundingClientRect().right : rect.right
        let width = (right - rect.left) / scale + headPadding + (th.offsetWidth - th.clientWidth) + HEAD_SPARE
        if (width > col.need){ col.need = width }
      })

      let fitted = {}
      for (let col of columns){
        if (col.fixed){ continue }
        let width = Math.max(col.need, MIN_FIT_WIDTH)
        if (col.roomy){ width = Math.max(width, col.usual) }
        // a couple of pixels to spare, widths are rounded on the way
        col.fit = Math.ceil(width) + 2
      }

      // the band over a component names it: its columns together are not narrower than that name
      let bands = viewport.querySelectorAll('thead tr:first-child th.wf-head-group')
      bands.forEach((th, index) => {
        let group = groups[index]
        if (!group){ return }
        let rt = th.querySelector('.wf-head-rt')
        let label = th.querySelector('.wf-head-group-label')
        let hide = th.querySelector('.wf-head-hide')
        if (!label){ return }
        let style = window.getComputedStyle(th)
        let wanted = (label.getBoundingClientRect().right - (rt || label).getBoundingClientRect().left) / scale
          + (hide ? hide.offsetWidth : 0) + (parseFloat(style.paddingLeft) || 0) + (parseFloat(style.paddingRight) || 0) + (th.offsetWidth - th.clientWidth) + HEAD_SPARE
        let have = group.columns.reduce((total, col) => { return total + (col.fixed ? col.own : col.fit) }, 0)
        // the last column that can be changed takes up the difference
        let last = group.columns.filter((col) => { return !col.fixed }).pop()
        if (last && wanted > have){ last.fit += Math.ceil(wanted - have) }
      })

      let changed = false
      for (let col of columns){
        if (col.fixed){ continue }
        let now = this.fittedWidths[col.key]
        // measuring is good to a pixel or two (a selected cell is measured another way): a column does not
        // twitch narrower by that much as the selection moves
        if (now && col.fit < now && now - col.fit <= FIT_SLACK){ col.fit = now }
        fitted[col.key] = col.fit
        if (col.fit !== now){ changed = true }
      }
      if (!changed && Object.keys(fitted).length === Object.keys(this.fittedWidths).length){ return }
      this.fittedWidths = fitted
      // narrower columns can leave the sheet moved past its end
      this.$nextTick(() => { this.moveTo(this.x, this.y) })
    },

    /**
    * What a drop down list takes up besides its text (the arrow and the space around the text),
    * which is the browser's and the system's to decide: measured on a copy left to size itself
    * @param {Element} select - one of the sheet's Type lists
    * @return {number} - pixels
    */
    selectChrome(select){
      if (typeof this.fitSelectChrome === 'number'){ return this.fitSelectChrome }
      let copy = document.createElement('select')
      copy.className = select.className
      copy.style.cssText = 'position: absolute; visibility: hidden; width: auto;'
      let option = document.createElement('option')
      option.textContent = 'Type'
      copy.appendChild(option)
      select.parentNode.appendChild(copy)
      this.fitSelectChrome = Math.max(0, copy.offsetWidth - this.textWidth('Type', copy)) + 1
      copy.remove()
      return this.fitSelectChrome
    },

    startResize(event, key, width){
      this.resizing = { key: key, mouseX: event.clientX, width: width }
      window.addEventListener('mousemove', this.resizeMove)
      window.addEventListener('mouseup', this.resizeEnd)
    },

    resizeMove(event){
      if (!this.resizing){ return }
      // the sheet might be zoomed, a pixel of mouse is not a pixel of column
      let width = this.resizing.width + (event.clientX - this.resizing.mouseX) / this.scale
      this.workflowStore.setColumnWidth(this.resizing.key, Math.max(MIN_COLUMN_WIDTH, width), false)
      event.preventDefault()
    },

    resizeEnd(){
      window.removeEventListener('mousemove', this.resizeMove)
      window.removeEventListener('mouseup', this.resizeEnd)
      if (this.resizing && this.workflowStore.columnWidths[this.resizing.key]){
        this.workflowStore.setColumnWidth(this.resizing.key, this.workflowStore.columnWidths[this.resizing.key], true)
      }
      this.resizing = null
    },

    /**
    * Things you click on or type in, the sheet should not be dragged from them
    */
    isInteractive(target){
      if (!target || !target.closest){ return false }
      return !!target.closest('input, textarea, select, button, a, label, [contenteditable], .wf-cell-editing, .wf-col-resize, .wf-scrollbar')
    },

    /**
    * A click on a field's header selects the column (clicking it again lets go)
    */
    headerClick(group, column){
      if (this.wasPanning){ return }
      if (this.workflowStore.isColumnSelected(group.key, column.key)){
        this.workflowStore.selectedColumn = null
      } else {
        this.workflowStore.selectColumn(group.key, column.key)
      }
    },

    /**
    * The group and column a selected column stands for, for the paste (see sheetKeyboard.paste)
    * @param {object} selected - {groupKey, columnKey}
    * @return {object|null} - {group, column}
    */
    columnForPaste(selected){
      let group = this.visibleGroups.filter((g) => { return g.key === selected.groupKey })[0]
      if (!group){ return null }
      let column = group.columns.filter((c) => { return c.key === selected.columnKey })[0]
      return column ? { group: group, column: column } : null
    },

    mouseDown(event){
      this.wasPanning = false
      if (event.button !== 0 || this.isInteractive(event.target)){ return }
      this.dragStart = { mouseX: event.clientX, mouseY: event.clientY, x: this.x, y: this.y }
      window.addEventListener('mousemove', this.mouseMove)
      window.addEventListener('mouseup', this.mouseUp)
    },

    mouseMove(event){
      if (!this.dragStart){ return }
      let dx = event.clientX - this.dragStart.mouseX
      let dy = event.clientY - this.dragStart.mouseY
      // a little slop so a click that moves a pixel is still a click
      if (!this.panning && Math.abs(dx) < 4 && Math.abs(dy) < 4){ return }
      this.panning = true
      this.wasPanning = true
      this.moveTo(this.dragStart.x + dx, this.dragStart.y + dy)
      event.preventDefault()
    },

    mouseUp(){
      window.removeEventListener('mousemove', this.mouseMove)
      window.removeEventListener('mouseup', this.mouseUp)
      this.dragStart = null
      this.panning = false
      // the click event fires right after this, wasPanning is cleared on the next mouse down
    },

    wheel(event){
      // let lists and text boxes inside the cell being edited scroll on their own
      if (!event.ctrlKey && !event.metaKey && event.target.closest && event.target.closest('.wf-cell-editing')){ return }
      event.preventDefault()
      if (event.ctrlKey || event.metaKey){
        // pinch on a trackpad comes through as ctrl + wheel
        let rect = this.$refs.viewport.getBoundingClientRect()
        this.zoomTo(this.scale * Math.exp(-event.deltaY * 0.01), event.clientX - rect.left, event.clientY - rect.top)
      } else {
        this.moveTo(this.x - event.deltaX, this.y - event.deltaY)
      }
    },

    /**
    * Keep the sheet from being dragged completely out of view
    */
    moveTo(x, y){
      let viewport = this.$refs.viewport
      let canvas = viewport.querySelector('.wf-table')
      let minX = Math.min(0, viewport.clientWidth - canvas.offsetWidth * this.scale - PAN_MARGIN)
      let minY = Math.min(0, viewport.clientHeight - canvas.offsetHeight * this.scale - PAN_MARGIN)
      // the top left corner stays put, the frozen header and record column sit there
      this.x = Math.min(0, Math.max(minX, x))
      this.y = Math.min(0, Math.max(minY, y))
    },

    /**
    * Zoom keeping the point under the mouse (or the middle of the view) where it is
    */
    zoomTo(scale, originX, originY){
      scale = Math.min(MAX_SCALE, Math.max(MIN_SCALE, scale))
      let viewport = this.$refs.viewport
      if (typeof originX === 'undefined'){
        originX = viewport.clientWidth / 2
        originY = viewport.clientHeight / 2
      }
      let ratio = scale / this.scale
      let x = originX - (originX - this.x) * ratio
      let y = originY - (originY - this.y) * ratio
      this.scale = scale
      this.moveTo(x, y)
    },

    /**
    * The scroll bar was used
    * @param {number} offset - how far to the left the sheet should be, in screen pixels
    */
    scrollTo(offset){
      this.moveTo(-offset, this.y)
    },

    /**
    * How wide the view and the table are, the scroll bar is drawn from these. Kept up to date by a
    * ResizeObserver: the window changes size, columns are shown, hidden and resized.
    */
    measure(){
      let viewport = this.$refs.viewport
      if (!viewport){ return }
      let table = viewport.querySelector('.wf-table')
      this.viewWidth = viewport.clientWidth
      this.drawnTableWidth = table ? table.offsetWidth : 0
    },

    zoomIn(){ this.zoomTo(this.scale * 1.2) },
    zoomOut(){ this.zoomTo(this.scale / 1.2) },
    resetView(){
      this.scale = 1
      this.x = 0
      this.y = 0
    },

  },
  mounted(){
    // not reactive, bookkeeping for select()
    this.selectingHere = false

    this.fitTimer = null
    this.fitCanvas = null
    this.fitSelectChrome = null
    // the columns are fitted to their values whenever what the table holds changes (not its styles: moving the
    // sheet, the widths themselves and the selection are attribute changes)
    if (typeof MutationObserver !== 'undefined'){
      this.contentObserver = new MutationObserver(() => { this.scheduleFit() })
      this.contentObserver.observe(this.$refs.viewport.querySelector('.wf-table'), { childList: true, subtree: true, characterData: true })
    }
    this.scheduleFit()

    this.measure()
    if (typeof ResizeObserver !== 'undefined'){
      this.sizeObserver = new ResizeObserver(() => { this.measure() })
      this.sizeObserver.observe(this.$refs.viewport)
      this.sizeObserver.observe(this.$refs.viewport.querySelector('.wf-table'))
    }
  },
  beforeUnmount(){
    if (this.sizeObserver){ this.sizeObserver.disconnect() }
    if (this.contentObserver){ this.contentObserver.disconnect() }
    window.clearTimeout(this.fitTimer)
    window.removeEventListener('mousemove', this.resizeMove)
    window.removeEventListener('mouseup', this.resizeEnd)
    window.removeEventListener('mousemove', this.mouseMove)
    window.removeEventListener('mouseup', this.mouseUp)
  },
}
</script>
