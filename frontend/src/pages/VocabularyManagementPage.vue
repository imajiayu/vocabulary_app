<template>
    <PageLayout
        with-topbar
        show-top-bar
        show-home-button
        show-stats-button
        max-width="72rem"
        content-class="management-content"
    >
        <template #topbar-center>
            <span class="title">单词管理</span>
        </template>
        <template #topbar-right>
            <div class="view-toggle-bar">
                <button
                    class="view-toggle-btn"
                    :class="{ active: viewMode === 'grid' }"
                    @click="switchView('grid')">
                    <LayoutGrid class="view-icon" />
                    <span>卡片</span>
                </button>
                <button
                    class="view-toggle-btn"
                    :class="{ active: viewMode === 'table' }"
                    @click="switchView('table')">
                    <TableIcon class="view-icon" />
                    <span>表格</span>
                </button>
            </div>
            <button v-if="viewMode === 'grid'" class="button" @click="handleOpenLoadAdjustment" :disabled="hasMoreWords">
                负荷调整
            </button>
            <button v-if="viewMode === 'grid'" class="button" @click="handleFixDefinitions" :disabled="hasMoreWords || defProgress.isActive.value">
                修复释义
            </button>
        </template>

        <!-- Loading State -->
        <Loading v-if="isLoading" text="加载中..." />

        <!-- Main Content -->
        <template v-else>
            <!-- 加载失败 / 进度指示器（两种模式共享） -->
            <LoadError v-if="loadError" :message="loadError" @retry="retry" />
            <div v-else-if="isLoadingMore" class="loading-progress">
                <div class="progress-info">
                    <span class="progress-text">
                        已加载 {{ words.length }}/{{ totalWords }} 个单词
                    </span>
                    <div class="loading-spinner-small"></div>
                </div>
                <div class="progress-bar">
                    <div
                        class="progress-fill"
                        :style="{ width: totalWords > 0 ? `${(words.length / totalWords) * 100}%` : '0%' }"
                    ></div>
                </div>
            </div>

            <div v-if="defProgress.isActive.value" class="loading-progress">
                <div class="progress-info">
                    <span class="progress-text">
                        {{ defProgress.label.value }} {{ defProgress.current.value }}/{{ defProgress.total.value }}
                        <template v-if="defProgress.failedCount.value > 0">
                            （失败 {{ defProgress.failedCount.value }}）
                        </template>
                    </span>
                    <div class="loading-spinner-small"></div>
                </div>
                <div class="progress-bar">
                    <div class="progress-fill" :style="{ width: `${defProgress.progress.value}%` }"></div>
                </div>
            </div>

            <div v-if="defProgress.showFailureSummary.value" class="failure-summary">
                <div class="failure-header">
                    <span class="failure-text">
                        {{ defProgress.failedWords.value.length }} 个单词释义获取失败
                    </span>
                    <button class="failure-dismiss" @click="defProgress.dismiss()">✕</button>
                </div>
                <div class="failure-words">
                    {{ defProgress.failedWords.value.join('、') }}
                </div>
            </div>

            <!-- ===== 卡片模式 ===== -->
            <template v-if="viewMode === 'grid'">
                <div class="top-controls">
                    <div class="control-item">
                        <WordInsertForm @word-inserted="handleWordInserted" @batch-word-inserted="handleBatchWordInserted" />
                    </div>
                    <div class="control-item">
                        <SearchFilter
                            :source="filters.source.value"
                            :search="filters.search.value"
                            :review-status="filters.reviewStatus.value"
                            :spell-status="filters.spellStatus.value"
                            :review-counts="filters.reviewCounts.value"
                            :spell-counts="filters.spellCounts.value"
                            :advanced-filter-count="filters.activeAdvancedFilterCount.value"
                            :advanced-expanded="advancedExpanded"
                            :all-words="words"
                            @update:source="filters.source.value = $event"
                            @update:search="filters.search.value = $event"
                            @update:review-status="filters.reviewStatus.value = $event as any"
                            @update:spell-status="filters.spellStatus.value = $event as any"
                            @toggle-advanced="advancedExpanded = !advancedExpanded" />
                    </div>
                </div>

                <AdvancedFilterPanel
                    :expanded="advancedExpanded"
                    :lapse-only="filters.lapseOnly.value"
                    :overdue-only="filters.overdueOnly.value"
                    :lapse-counts="filters.lapseCounts.value"
                    :overdue-counts="filters.overdueCounts.value"
                    :ease-preset="filters.easePreset.value"
                    :date-added-preset="filters.dateAddedPreset.value"
                    :date-added-custom="filters.dateAddedCustom.value"
                    :last-review-preset="filters.lastReviewPreset.value"
                    :has-active-advanced-filters="filters.activeAdvancedFilterCount.value > 0"
                    @update:lapse-only="filters.lapseOnly.value = $event"
                    @update:overdue-only="filters.overdueOnly.value = $event"
                    @update:ease-preset="filters.easePreset.value = $event"
                    @update:date-added-preset="filters.dateAddedPreset.value = $event"
                    @update:date-added-custom="filters.dateAddedCustom.value = $event"
                    @update:last-review-preset="filters.lastReviewPreset.value = $event"
                    @reset-advanced="filters.resetAdvancedFilters()"
                    @close="advancedExpanded = false" />

                <div class="words-section">
                    <WordGrid
                        ref="wordGridRef"
                        :words="words"
                        :filtered-words="filters.filteredWords.value"
                        :search-query="filters.search.value"
                        :filter-key="filters.filterKey.value"
                        @show-detail="handleShowDetail"
                        @batch-delete="removeWords"
                        @batch-update="upsertWords" />
                </div>
            </template>

            <!-- ===== 表格模式 ===== -->
            <template v-else>
                <ConditionFilterBar
                    :conditions="tableFilters.conditions.value"
                    v-model:logic-mode="tableFilters.logicMode.value"
                    :filtered-count="tableFilters.filteredWords.value.length"
                    :total-count="words.length"
                    @add-condition="tableFilters.addCondition()"
                    @remove-condition="tableFilters.removeCondition($event)"
                    @update-condition="tableFilters.updateCondition($event.id, $event.partial)"
                    @clear-all="tableFilters.clearAll()" />

                <WordTable
                    ref="wordTableRef"
                    :filtered-words="tableFilters.filteredWords.value"
                    :filter-key="tableFilters.filterKey.value"
                    :all-words="words"
                    :all-words-loaded="!hasMoreWords"
                    :available-sources="availableSources"
                    @saved="upsertWords([$event])"
                    @word-added="handleTableWordAdded"
                    @batch-delete="removeWords"
                    @dirty-change="tableDirtyCount = $event" />
            </template>

            <!-- 详情弹窗 - 使用 store 管理状态 -->
            <WordEditorModal />

            <!-- 负荷调整弹窗 -->
            <LoadAdjustmentModal ref="loadAdjustmentRef" @applied="handleRescheduled" />
        </template>
    </PageLayout>
</template>

<script setup lang="ts">
import { ref, computed, onMounted, onUnmounted } from 'vue';
import { useBreakpoint } from '@/shared/composables/useBreakpoint';
import WordInsertForm from '@/features/vocabulary/editor/WordInsertForm.vue';
import SearchFilter from '@/features/vocabulary/grid/SearchFilter.vue';
import AdvancedFilterPanel from '@/features/vocabulary/grid/AdvancedFilterPanel.vue';
import ConditionFilterBar from '@/features/vocabulary/grid/ConditionFilterBar.vue';
import WordGrid from '@/features/vocabulary/grid/WordGrid.vue';
import WordTable from '@/features/vocabulary/grid/WordTable.vue';
import { LayoutGrid, Table as TableIcon } from 'lucide-vue-next';
import WordEditorModal from '@/features/vocabulary/editor/WordEditorModal.vue';
import LoadAdjustmentModal from '@/features/vocabulary/editor/LoadAdjustmentModal.vue';
import Loading from '@/shared/components/feedback/Loading.vue'
import LoadError from '@/shared/components/feedback/LoadError.vue'
import PageLayout from '@/shared/components/layout/PageLayout.vue';
import type { Word, SourceLang } from '@/shared/types';
import { normalizeWordText } from '@/shared/config/sourceLanguage';
import { useSourceSelectionReadOnly } from '@/shared/composables/useSourceSelection';
import { useWordFilters } from '@/features/vocabulary/grid/useWordFilters';
import { useConditionFilters } from '@/features/vocabulary/grid/useConditionFilters';
import { api } from '@/shared/api';
import { useSettings } from '@/shared/composables/useSettings';
import { useWordEditorStore } from '@/features/vocabulary/stores/wordEditor';
import { logger } from '@/shared/utils/logger';
import { concurrentMap } from '@/shared/utils/concurrent';
import { useDefinitionProgress } from '@/features/vocabulary/editor/composables';
import { useWordsSync } from '@/features/vocabulary/cache/useWordsSync';
import { useToast } from '@/shared/composables/useToast';
import { useConfirm } from '@/shared/composables/useConfirm';

const toast = useToast();
const { confirm } = useConfirm();
const {
    words, isLoading, isLoadingMore, hasMoreWords, totalWords, loadError,
    getWord, upsertWords, removeWords, start, retry,
} = useWordsSync();
const defProgress = useDefinitionProgress();
const filters = useWordFilters(words);
const tableFilters = useConditionFilters(words);
const advancedExpanded = ref(false);

// Word Editor Store
const wordEditorStore = useWordEditorStore();
const wordGridRef = ref<InstanceType<typeof WordGrid>>();
const wordTableRef = ref<InstanceType<typeof WordTable>>();
const loadAdjustmentRef = ref<InstanceType<typeof LoadAdjustmentModal>>();

// 视图模式：卡片网格 vs Excel 表格编辑
const viewMode = ref<'grid' | 'table'>('grid');
const tableDirtyCount = ref(0);

const switchView = async (mode: 'grid' | 'table') => {
    if (mode === viewMode.value) return;
    if (viewMode.value === 'table' && tableDirtyCount.value > 0) {
        if (!(await confirm(`表格中有 ${tableDirtyCount.value} 项未保存的变更，切换视图将丢弃，是否继续？`))) {
            return;
        }
    }
    viewMode.value = mode;
};

// 抓取释义并逐词落到列表；失败的词汇总在进度条下方
const fetchDefinitions = async (targets: Word[], label: string) => {
    let threads = 3;
    try {
        threads = (await loadSettings()).management.definitionFetchThreads;
    } catch {
        // 使用默认值
    }

    defProgress.start(targets.length, label);
    await concurrentMap(targets, async (word) => {
        try {
            const updatedWord = await api.words.fetchDefinition(word.id);
            defProgress.increment();
            // 抓取期间词可能已被删掉，不能再写回列表
            if (!getWord(word.id)) return;
            upsertWords([updatedWord]);
            wordTableRef.value?.syncWord(updatedWord);
            if (wordEditorStore.isOpen && wordEditorStore.currentWord?.id === word.id) {
                wordEditorStore.updateCurrentWord(updatedWord);
            }
        } catch (error) {
            defProgress.incrementFailed(word.word);
            logger.error('Failed to fetch definition:', error);
        }
    }, threads);
    defProgress.finish();
};

// 表格视图新增单词
const handleTableWordAdded = (word: Word) => {
    upsertWords([word]);
    return fetchDefinitions([word], '获取释义');
};

// 使用全局设置管理
const { settings, loadSettings } = useSettings();

// Use read-only composable to get WordIndex selection
const { currentSource, availableSources: sourcesFromSelection, initializeFromData } = useSourceSelectionReadOnly();

const availableSources = computed(() => {
    const fromSelection = sourcesFromSelection.value ?? []
    if (fromSelection.length > 0) return fromSelection
    const sources = new Set(words.value.map(w => w.source).filter(Boolean))
    return [...sources]
})

// 桌面端隐藏页面滚动条
const { isDesktop } = useBreakpoint()

onMounted(async () => {
    if (isDesktop.value) document.documentElement.classList.add('hide-scrollbar')
    await initializeFromData();
    if (currentSource.value) {
        filters.source.value = currentSource.value;
    }
    await start();
});

// 打开负荷调整
const handleOpenLoadAdjustment = () => {
    loadAdjustmentRef.value?.open(filters.source.value)
}

// 负荷调整只在库里改了日期，这里把新日期同步到列表和缓存
const handleRescheduled = (
    field: 'next_review' | 'spell_next_review',
    changes: { wordId: number, newDate: string }[],
) => {
    upsertWords(changes.flatMap(({ wordId, newDate }) => {
        const word = getWord(wordId);
        return word ? [{ ...word, [field]: newDate }] : [];
    }));
}

// 显示详情 - 使用 store.open() 打开模态框
const handleShowDetail = (word: Word) => {
    wordEditorStore.open(word);

    const customSources = settings.value?.sources?.customSources as Record<string, SourceLang> | undefined
    const lang: SourceLang = customSources?.[word.source || ''] ?? 'en'
    wordEditorStore.setDuplicateChecker(async (wordText, excludeId) => {
        const normalized = normalizeWordText(wordText, lang)
        if (!hasMoreWords.value) {
            return words.value.some(w =>
                w.id !== excludeId && w.word.normalize('NFC').toLowerCase() === normalized
            )
        }
        return api.words.checkWordExistsDirect(wordText, excludeId, lang)
    });

    // 不监听 onClose：它在删除后、以及放弃编辑时也会带着当前词触发，写回列表会让已删的词复活
    wordEditorStore.onWordDeleted((wordId: number) => removeWords([wordId]));

    wordEditorStore.onWordUpdated((updatedWord: Word) => {
        // 弹窗里的操作返回得比删除晚时，词已经不在了，不能再写回列表
        if (!getWord(updatedWord.id)) return;
        upsertWords([updatedWord]);
        wordTableRef.value?.syncWord(updatedWord);
    });
};

const handleWordInserted = (word: Word) => handleBatchWordInserted([word]);

const handleBatchWordInserted = (insertedWords: Word[]) => {
    if (insertedWords.length === 0) return;
    upsertWords(insertedWords);
    insertedWords.forEach(word => wordGridRef.value?.addNewWordId(word.id));
    return fetchDefinitions(insertedWords, '获取释义');
};

const handleFixDefinitions = () => {
    const isEmptyDefinition = (def: Word['definition']) =>
        !def || (typeof def === 'object' && (!def.definitions || def.definitions.length === 0));

    const emptyWords = words.value.filter(w => isEmptyDefinition(w.definition));

    if (emptyWords.length === 0) {
        toast.info('所有单词均已有释义，无需修复。');
        return;
    }
    return fetchDefinitions(emptyWords, '修复释义');
};

onUnmounted(() => {
    document.documentElement.classList.remove('hide-scrollbar')
})
</script>

<style scoped>
.top-controls {
    display: flex;
    align-items: stretch;
    gap: var(--space-4);
    margin-bottom: 0;
}

.control-item {
    flex: 1;
    display: flex;
}

.control-item > * {
    flex: 1;
}

.words-section {
    background: var(--color-surface-card);
    border-radius: var(--radius-md);
    box-shadow: var(--shadow-md);
    border: 1px solid var(--color-border-light);
    padding: var(--space-6);
}

/* 视图切换（现在在 topbar 内） */
.view-toggle-bar {
    display: inline-flex;
    align-items: center;
    gap: 0;
    background: var(--color-bg-secondary);
    border: 1px solid var(--color-border-medium);
    border-radius: var(--radius-sm);
    padding: 2px;
}
.view-toggle-btn {
    display: inline-flex;
    align-items: center;
    gap: var(--space-1);
    padding: var(--space-1) var(--space-3);
    background: transparent;
    border: none;
    border-radius: var(--radius-xs);
    color: var(--color-text-secondary);
    font-size: var(--font-size-sm);
    font-family: var(--font-ui);
    cursor: pointer;
    transition: var(--transition-fast);
}
.view-toggle-btn:hover {
    color: var(--color-text-primary);
}
.view-toggle-btn.active {
    background: var(--color-surface-card);
    color: var(--color-brand-primary);
    box-shadow: var(--shadow-sm);
}
.view-icon {
    width: 14px;
    height: 14px;
}

/* 批量加载进度指示器 */
.loading-progress {
    padding: var(--space-4);
    padding-bottom: var(--space-6);
}

.progress-info {
    display: flex;
    align-items: center;
    justify-content: space-between;
    margin-bottom: var(--space-3);
}

.progress-text {
    font-family: var(--font-ui);
    font-size: var(--font-size-sm);
    color: var(--color-text-primary);
    font-weight: var(--font-weight-medium);
}

.loading-spinner-small {
    width: 1rem;
    height: 1rem;
    border: 2px solid var(--color-border-light);
    border-top: 2px solid var(--color-brand-primary);
    border-radius: var(--radius-full);
    animation: spin 1s linear infinite;
}

.progress-bar {
    width: 100%;
    height: 0.5rem;
    background: var(--color-border-light);
    border-radius: var(--radius-full);
    overflow: hidden;
}

.progress-fill {
    height: 100%;
    background: var(--gradient-primary);
    border-radius: var(--radius-full);
    transition: width 0.3s ease;
}

/* 释义获取失败摘要 */
.failure-summary {
    padding: var(--space-4);
    padding-bottom: var(--space-6);
    border-bottom: 1px solid var(--color-border-light);
}

.failure-header {
    display: flex;
    align-items: center;
    justify-content: space-between;
    margin-bottom: var(--space-2);
}

.failure-text {
    font-family: var(--font-ui);
    font-size: var(--font-size-sm);
    color: var(--color-danger);
    font-weight: var(--font-weight-medium);
}

.failure-dismiss {
    background: none;
    border: none;
    color: var(--color-text-tertiary);
    cursor: pointer;
    padding: var(--space-1) var(--space-2);
    font-size: var(--font-size-sm);
    border-radius: var(--radius-xs);
    line-height: 1;
}

.failure-dismiss:hover {
    color: var(--color-text-primary);
    background: var(--color-bg-tertiary);
}

.failure-words {
    font-family: var(--font-serif);
    font-size: var(--font-size-sm);
    color: var(--color-text-secondary);
    line-height: 1.6;
    word-break: break-word;
}

/* 移动端适配 */
@media (max-width: 768px) {
    .top-controls {
        flex-direction: column;
        align-items: stretch;
        gap: var(--space-4);
    }

    .words-section {
        padding: var(--space-4);
        border-radius: var(--radius-default);
    }

    .loading-progress {
        margin-top: var(--space-4);
        padding: var(--space-3);
    }

    .progress-text {
        font-size: var(--font-size-xs);
    }
}

/* 横屏适配 */
@media (max-height: 500px) and (orientation: landscape) {
    .words-section {
        padding: var(--space-3);
    }
}
</style>
