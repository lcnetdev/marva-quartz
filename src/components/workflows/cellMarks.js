/**
 * Workflows: which cell is selected, being edited or copied, and which column is selected, kept
 * so that a cell can look itself up by key.
 *
 * A sheet has thousands of cells. When each of them read workflowStore.selectedCell to see if it
 * is the selected one, every cell of the sheet was asked again each time the selection moved:
 * around 100 ms a key on a sheet of 8,000 cells, the arrow keys could not keep up. Here what the
 * store has is kept as the keys of reactive objects. A cell reads its own key only, so a move
 * reaches the cell that was selected and the one that is now, and no others.
 *
 * Used by the two views of a session (WorkflowGrid, WorkflowPages), which provide it to their
 * cells as `wfMarks`. The store stays the place the selection is set and read from, this follows it.
 */

import { useWorkflowStore } from '@/stores/workflow'

/**
* @param {string} rowId
* @param {number} line
* @param {number} col
* @return {string} - the key of a cell by where it is: wfMarks.selected
*/
export function positionKey(rowId, line, col){
  return rowId + '|' + line + '|' + col
}

/**
* @param {string} rowId
* @param {string} guid - of the cell
* @param {string} key - of the column
* @return {string} - the key of a cell by the field it holds: wfMarks.editing, wfMarks.copying
*/
export function fieldKey(rowId, guid, key){
  return rowId + '|' + guid + '|' + key
}

/**
* @param {string} groupKey
* @param {string} columnKey
* @return {string} - the key of a column: wfMarks.column
*/
export function columnKey(groupKey, columnKey){
  return groupKey + '|' + columnKey
}

export default {
  provide(){
    return { wfMarks: this.wfMarks }
  },
  data(){
    return {
      // each holds at most one key, set to true
      wfMarks: { selected: {}, editing: {}, copying: {}, column: {} },
    }
  },
  created(){
    let ws = useWorkflowStore()
    // right away (flush: sync), so anything that reads a mark after setting the store's value has it
    let follow = (name, source, toKey) => {
      this.$watch(source, (value) => {
        let marks = this.wfMarks[name]
        let key = value ? toKey(value) : null
        for (let k of Object.keys(marks)){
          if (k !== key){ delete marks[k] }
        }
        if (key !== null && !marks[key]){ marks[key] = true }
      }, { immediate: true, flush: 'sync' })
    }
    follow('selected', () => { return ws.selectedCell }, (c) => { return positionKey(c.rowId, c.line, c.col) })
    follow('editing', () => { return ws.editingCell }, (c) => { return fieldKey(c.rowId, c.guid, c.key) })
    follow('copying', () => { return ws.copying }, (c) => { return fieldKey(c.rowId, c.guid, c.key) })
    follow('column', () => { return ws.selectedColumn }, (c) => { return columnKey(c.groupKey, c.columnKey) })
  },
}
