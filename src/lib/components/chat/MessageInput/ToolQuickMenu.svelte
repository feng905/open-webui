<script lang="ts">
	import { getContext, onMount, tick } from 'svelte';
	import { fly } from 'svelte/transition';

	import { tools as _tools, showSettings, user } from '$lib/stores';
	import { getTools } from '$lib/apis/tools';
	import { resolveLocalizedResource } from '$lib/utils/localizedContent';

	import Switch from '$lib/components/common/Switch.svelte';
	import Search from '$lib/components/icons/Search.svelte';
	import Wrench from '$lib/components/icons/Wrench.svelte';
	import Cog6 from '$lib/components/icons/Cog6.svelte';

	const i18n = getContext('i18n') as any;

	export let show = false;
	export let selectedToolIds: string[] = [];
	export let oauthRedirectHandler: Function = () => {};
	/** 触发按钮的容器元素，用于计算向上/向下弹出 */
	export let anchor: HTMLElement | null = null;

	let tools: Record<string, any> | null = null;
	let query = '';
	let searchEl: HTMLInputElement;
	let panelEl: HTMLDivElement;
	let pos = { left: 0, top: 0 };

	/**
	 * 与项目 Dropdown 一致：把浮层挂到 document.body，
	 * 避免被 composer / 推荐列表的层叠上下文遮挡（表现为背景透明）。
	 */
	function portal(node: HTMLElement) {
		document.body.appendChild(node);
		return {
			destroy() {
				node.parentNode?.removeChild(node);
			}
		};
	}

	$: toolIds = Object.keys(tools ?? {});
	$: filteredIds = toolIds.filter((id) => {
		const q = query.trim().toLowerCase();
		if (!q) return true;
		const tool = tools?.[id];
		return `${tool?.name ?? ''} ${id}`.toLowerCase().includes(q);
	});
	// 与 IntegrationsMenu 一致的三段分组，MCP 服务器单独置顶。
	$: groups = [
		[$i18n.t('Tool Servers', { defaultValue: 'MCP 工具' }), filteredIds.filter((id) => id.startsWith('server:mcp:'))],
		[
			$i18n.t('Other Tool Servers', { defaultValue: '其他工具服务' }),
			filteredIds.filter((id) => id.startsWith('server:') && !id.startsWith('server:mcp:'))
		],
		[$i18n.t('Workspace'), filteredIds.filter((id) => !id.startsWith('server:'))]
	].filter(([, ids]) => ids.length > 0);

	const loadTools = async () => {
		if ($_tools === null) {
			try {
				_tools.set(await getTools(localStorage.token));
			} catch {
				return;
			}
		}
		tools = ($_tools ?? []).reduce((acc: Record<string, any>, tool: any) => {
			acc[tool.id] = { ...tool, description: tool.meta?.description };
			return acc;
		}, {});
	};

	/** 首页输入框偏上时向下弹，会话中靠近底部时向上弹 */
	const updatePosition = () => {
		if (!anchor || !panelEl) return;
		const rect = anchor.getBoundingClientRect();
		const w = panelEl.offsetWidth || 352;
		const h = panelEl.offsetHeight || 360;
		const below = window.innerHeight - rect.bottom;
		const above = rect.top;
		const placeBelow = below >= h || below >= above;
		pos = {
			left: Math.max(8, Math.min(rect.left, window.innerWidth - w - 8)),
			top: Math.max(8, placeBelow ? rect.bottom + 8 : rect.top - h - 8)
		};
	};

	$: if (show && tools === null) {
		void loadTools().then(() => tick()).then(updatePosition);
	}

	$: if (show && tools !== null) {
		tick().then(() => {
			updatePosition();
			searchEl?.focus();
		});
	}

	/** 与 IntegrationsMenu.toggleTool 保持一致：含 OAuth 未授权跳转逻辑 */
	const toggleTool = async (toolId: string, e: Event) => {
		const tool = tools?.[toolId];
		if (!tool) return;

		if (!(tool.authenticated ?? true)) {
			e.preventDefault();
			const parts = toolId.split(':');
			oauthRedirectHandler({
				id: toolId,
				serverId: parts.at(-1) ?? toolId,
				authType: parts.length > 1 ? (parts[0] === 'server' ? parts[1] : parts[0]) : null
			});
			return;
		}

		const state = !selectedToolIds.includes(toolId);
		await tick();
		selectedToolIds = state
			? [...selectedToolIds, toolId]
			: selectedToolIds.filter((id) => id !== toolId);
	};

	const disableAll = () => {
		selectedToolIds = [];
	};

	const goSettings = () => {
		if ($user?.role !== 'admin') return;
		showSettings.set('admin:integrations');
		show = false;
	};

	/** 面板已移到 body，关闭与快捷键在此处理 */
	const onDocClick = (e: MouseEvent) => {
		if (!show) return;
		const target = e.target as Node;
		if (anchor?.contains(target) || panelEl?.contains(target)) return;
		show = false;
	};

	const onKeydown = (e: KeyboardEvent) => {
		if (!show) return;
		if (e.key === 'Escape') {
			show = false;
		} else if (
			e.key === '/' &&
			!(e.target instanceof HTMLInputElement) &&
			!(e.target instanceof HTMLTextAreaElement)
		) {
			e.preventDefault();
			searchEl?.focus();
		}
	};

	onMount(() => {
		document.addEventListener('click', onDocClick);
		window.addEventListener('keydown', onKeydown);
		window.addEventListener('resize', updatePosition);
		window.addEventListener('scroll', updatePosition, true);

		return () => {
			document.removeEventListener('click', onDocClick);
			window.removeEventListener('keydown', onKeydown);
			window.removeEventListener('resize', updatePosition);
			window.removeEventListener('scroll', updatePosition, true);
		};
	});
</script>

{#if show}
	<div
		use:portal
		bind:this={panelEl}
		class="fixed z-[100] w-[22rem] max-w-[calc(100vw-1rem)] overflow-hidden rounded-2xl border border-base-200 bg-white text-base-800 shadow-xl outline-hidden dark:border-base-700 dark:bg-base-900 dark:text-base-100"
		style:left="{pos.left}px"
		style:top="{pos.top}px"
		role="dialog"
		aria-label={$i18n.t('Manage Tools', { defaultValue: '管理工具' })}
		tabindex="-1"
		in:fly={{ y: 6, duration: 140 }}
	>
		<div class="flex items-center gap-2 px-3 pt-2.5 pb-1.5">
			<span class="text-sm font-medium">{$i18n.t('Tools')}</span>
			<span class="text-xs text-base-400 dark:text-base-500">
				{(selectedToolIds ?? []).length}/{toolIds.length} {$i18n.t('enabled', {
					defaultValue: '已启用'
				})}
			</span>
			<span class="flex-1"></span>
			<button
				type="button"
				class="rounded-md px-1.5 py-0.5 text-xs text-base-500 transition-colors hover:bg-base-100 hover:text-base-800 dark:text-base-400 dark:hover:bg-base-800 dark:hover:text-base-100"
				on:click={disableAll}
			>
				{$i18n.t('Disable all', { defaultValue: '全部关闭' })}
			</button>
		</div>

		<div
			class="mx-2 flex h-8 items-center gap-2 rounded-lg bg-base-100/70 px-2.5 dark:bg-base-800/60"
		>
			<Search className="size-3.5 shrink-0 text-base-400" strokeWidth="2" />
			<input
				bind:this={searchEl}
				bind:value={query}
				class="w-full bg-transparent text-xs outline-hidden placeholder:text-base-400 dark:placeholder:text-base-500"
				placeholder={$i18n.t('Search tools')}
				aria-label={$i18n.t('Search tools')}
			/>
		</div>

		<div
			class="max-h-[min(21rem,calc(100vh-13rem))] overflow-y-auto overflow-x-hidden py-1 scrollbar-thin"
		>
			{#if filteredIds.length === 0}
				<div class="py-4 text-center text-xs text-base-400">{$i18n.t('No tools found')}</div>
			{:else}
				{#each groups as [label, ids]}
					<div class="px-3 pt-1.5 pb-0.5 text-[0.6875rem] text-base-400 dark:text-base-500">
						{label}
					</div>
					{#each ids as toolId}
						<div
							class="relative mx-1 flex h-9 items-center gap-2 rounded-xl px-2 text-sm transition-colors hover:bg-base-100/70 dark:hover:bg-base-800/60"
							role="presentation"
							on:click={(e) => toggleTool(toolId, e)}
						>
							{#if !(tools?.[toolId]?.authenticated ?? true)}
								<!-- Unauthenticated: dim the row; the click still bubbles to toggleTool (OAuth). -->
								<div class="absolute inset-0 z-10 cursor-pointer rounded-xl opacity-50"></div>
							{/if}
							<button
								type="button"
								class="flex min-w-0 flex-1 items-center gap-2 text-left focus-visible:outline-none!"
								role="switch"
								aria-checked={selectedToolIds.includes(toolId)}
							>
								<span class="shrink-0 text-base-500 dark:text-base-400">
									<Wrench className="size-4" strokeWidth="1.6" />
								</span>
								<span class="min-w-0 flex-1 truncate">
									{resolveLocalizedResource(tools?.[toolId], $i18n.language, 'name')}
								</span>
							</button>
							<div inert><Switch state={selectedToolIds.includes(toolId)} /></div>
						</div>
					{/each}
				{/each}
			{/if}
		</div>

		<div
			class="flex items-center justify-between border-t border-base-200/70 px-3 py-2 dark:border-base-700/60"
		>
			<span class="text-[0.6875rem] text-base-400 dark:text-base-500">
				{$i18n.t('Press / to search', { defaultValue: '按 / 快速搜索' })}
			</span>
			{#if $user?.role === 'admin'}
				<button
					type="button"
					class="flex items-center gap-1 text-xs text-base-500 transition-colors hover:text-base-800 dark:text-base-400 dark:hover:text-base-100"
					on:click={goSettings}
				>
					<Cog6 className="size-3.5" />
					{$i18n.t('Manage MCP servers', { defaultValue: '管理 MCP 服务器' })}
				</button>
			{/if}
		</div>
	</div>
{/if}
