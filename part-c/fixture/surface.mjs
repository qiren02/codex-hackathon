export function staffRows(state, staffId) {
  return state.tasks.filter(task => !staffId || task.assignee_staff_id === staffId).map(task => ({
    ...task,
    actionable: task.status === 'assigned' || task.status === 'acknowledged',
    table_label: state.tables.find(table => table.table_id === task.table_id)?.label ?? task.table_id,
  }));
}
