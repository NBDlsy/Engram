/**
 * DocsView - 文档页视图
 * V0.9.11
 *
 * 使用 LayoutTabs (Portal 到 Header) 实现无框流体设计
 */

import React, { useMemo, useRef, useState } from 'react';
import { Search } from 'lucide-react';
import { LayoutTabs } from '@/ui/components/layout/LayoutTabs';
import { DOCS } from '@/docs';
import type { Tab } from '@/ui/components/layout/TabPills';
import './docs.css';

interface DocsViewProps {
    initialTab?: string;
}

// 文档沿用 MainLayout 的滚动区域，避免叠加第二层滚动条。
const findScrollContainer = (element: HTMLElement | null): HTMLElement | null => {
    let container = element?.parentElement || null;
    while (container?.closest('.engram-app-root')) {
        if (['auto', 'scroll'].includes(getComputedStyle(container).overflowY)) {
            return container;
        }
        container = container.parentElement;
    }
    return null;
};

export const DocsView: React.FC<DocsViewProps> = ({ initialTab }) => {
    const [activeDocId, setActiveDocId] = useState<string>(initialTab || DOCS[0]?.id || '');
    const [searchQuery, setSearchQuery] = useState('');
    const contentRef = useRef<HTMLElement>(null);
    const scrollRef = useRef<HTMLDivElement>(null);
    const [outline, setOutline] = useState<{ id: string; title: string }[]>([]);

    // 监听 initialTab 变化
    React.useEffect(() => {
        if (initialTab) {
            setActiveDocId(initialTab);
        }
    }, [initialTab]);

    // 当前激活的文档
    const activeDoc = useMemo(() =>
        DOCS.find(d => d.id === activeDocId) || DOCS[0],
        [activeDocId]
    );

    // 过滤文档（简单关键词匹配）
    const filteredDocs = useMemo(() => {
        if (!searchQuery.trim()) {return DOCS;}
        const query = searchQuery.toLowerCase();
        return DOCS.filter(doc =>
            doc.label.toLowerCase().includes(query) ||
            doc.keywords?.some(k => k.toLowerCase().includes(query))
        );
    }, [searchQuery]);

    // 转换为 TabPills 格式
    const tabs: Tab[] = useMemo(() =>
        filteredDocs.map(doc => ({
            icon: <doc.icon size={14} />,
            id: doc.id,
            label: doc.label,
        })),
        [filteredDocs]
    );

    const ActiveComponent = activeDoc?.component;

    React.useEffect(() => {
        const content = contentRef.current;
        findScrollContainer(scrollRef.current)?.scrollTo({ top: 0, behavior: 'instant' });
        if (!content) {
            setOutline([]);
            return;
        }

        // 沿用 MDX 的原生表格，为窄屏逐项阅读提供列名。
        content.querySelectorAll('table').forEach(table => {
            const headers = Array.from(table.querySelectorAll('thead th'));
            table.dataset.columns = String(headers.length);
            headers.forEach(header => header.setAttribute('scope', 'col'));
            table.querySelectorAll('tbody tr').forEach(row => {
                Array.from(row.children).forEach((cell, index) => {
                    cell.setAttribute('data-label', headers[index]?.textContent?.trim() || '');
                });
            });
        });

        setOutline(Array.from(content.querySelectorAll('h2')).map((heading, index) => {
            heading.id = `engram-doc-${activeDocId}-${index}`;
            return { id: heading.id, title: heading.textContent?.trim() || '' };
        }));
    }, [activeDocId, ActiveComponent]);

    // 搜索输入框作为右侧 actions
    const searchAction = (
        <div className="relative">
            <Search size={14} className="absolute left-2.5 top-1/2 -translate-y-1/2 text-muted-foreground" />
            <input
                type="text"
                placeholder="搜索文档..."
                value={searchQuery}
                onChange={(e) => setSearchQuery(e.target.value)}
                className="w-40 pl-8 pr-3 py-1 text-sm bg-muted/30 border border-border/50 rounded-md
                         focus:outline-none focus:ring-1 focus:ring-primary/30 focus:border-primary/50
                         placeholder:text-muted-foreground/60 transition-all duration-[var(--duration-fast)]"
            />
        </div>
    );

    return (
        <div className="engram-docs-view min-w-0">
            {/* Portal 到 Header 的 Tabs */}
            <LayoutTabs
                tabs={tabs}
                activeTab={activeDocId}
                onChange={setActiveDocId}
                actions={searchAction}
            />

            {/* 文档内容区 */}
            <div ref={scrollRef}>
                <div className="engram-docs-layout">
                    {ActiveComponent ? (
                        <>
                            <article ref={contentRef} id="engram-docs-content">
                                <ActiveComponent />
                            </article>
                            {outline.length > 0 && (
                                <nav className="engram-docs-outline" aria-label="本页章节">
                                    <span className="engram-docs-outline-title">本页目录</span>
                                    <div className="engram-docs-outline-links">
                                        {outline.map(section => (
                                            <a key={section.id} href={`#${section.id}`} onClick={event => {
                                                event.preventDefault();
                                                const heading = document.getElementById(section.id);
                                                const scroll = findScrollContainer(scrollRef.current);
                                                if (heading && scroll) {
                                                    const offset = parseFloat(getComputedStyle(heading).scrollMarginTop) || 0;
                                                    scroll.scrollTo({
                                                        top: scroll.scrollTop + heading.getBoundingClientRect().top - scroll.getBoundingClientRect().top - offset,
                                                        behavior: 'instant',
                                                    });
                                                }
                                            }}>
                                                {section.title}
                                            </a>
                                        ))}
                                    </div>
                                </nav>
                            )}
                        </>
                    ) : (
                        <div className="text-center text-muted-foreground py-12">
                            暂无文档内容
                        </div>
                    )}
                </div>
            </div>
        </div >
    );
};

