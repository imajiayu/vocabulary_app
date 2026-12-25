import { ref, type Ref } from 'vue'

/**
 * 展开/折叠集合：维护一个"已展开 id"的响应式 Set，提供 toggle / isExpanded / expand / collapse / clear。
 *
 * 抽自 useSpeakingData（part / topic）与 useWritingData（folder）三处逐字重复的 has?delete:add 切换。
 * set 直接暴露，兼容调用方现存的 .add / .delete / .clear / 整体重赋值等直接操作。
 */
export function useExpandableSet<T>(initial: Iterable<T> = []) {
  const set = ref(new Set<T>(initial)) as Ref<Set<T>>

  function toggle(id: T) {
    if (set.value.has(id)) set.value.delete(id)
    else set.value.add(id)
  }
  function isExpanded(id: T): boolean {
    return set.value.has(id)
  }
  function expand(id: T) {
    set.value.add(id)
  }
  function collapse(id: T) {
    set.value.delete(id)
  }
  function clear() {
    set.value.clear()
  }

  return { set, toggle, isExpanded, expand, collapse, clear }
}
