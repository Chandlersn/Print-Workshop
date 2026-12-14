import { reactive } from 'vue'

// Access the same recovery dialog without changing tabs or discarding an editor draft.
export const trashNav = reactive({ request: 0, change: null })
