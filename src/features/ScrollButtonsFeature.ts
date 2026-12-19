import { MarkdownView, WorkspaceLeaf, setIcon } from "obsidian";
import type { Feature, FeatureSettingsDefinition, ScrollingPlugin } from "@core/Feature";

const DEFAULT_BUTTON_CSS = `.scrolling-overlay-button-container {
    top: calc(var(--header-height) + var(--size-4-3));
}

body.is-mobile .scrolling-overlay-button-container {
    top: calc(var(--view-header-height) + var(--view-header-top-offset) + var(--size-4-3));
}

.scrolling-overlay-button {
    opacity: 0.8;
}`;

/** Duration of the eased ending in ms. */
const SMOOTH_SCROLL_DURATION = 300;
/** Length of the eased ending as a fraction of the viewport height. */
const SMOOTH_SCROLL_DISTANCE = 0.5;

export class ScrollButtonsFeature implements Feature {
    public readonly settings = {
        heading: "Scroll buttons",
        items: [
            {
                name: "Show top/bottom scroll buttons",
                desc: "Adds buttons to scroll to the top/bottom of the file.",
                control: {
                    type: "toggle",
                    key: "scrollButtonsEnabled",
                    defaultValue: false,
                },
                onChange: (): void => {
                    this.setup();
                },
            },
            {
                name: "Smooth scrolling",
                desc: "Animate scroll instead of jumping there.",
                control: {
                    type: "toggle",
                    key: "scrollButtonsSmooth",
                    defaultValue: false,
                    disabled: (): boolean => {
                        return this.plugin.settings.scrollButtonsEnabled === false;
                    },
                },
            },
            {
                name: "Use custom button CSS",
                desc: "Override button styles with custom CSS.",
                control: {
                    type: "toggle",
                    key: "scrollButtonsCustomCssEnabled",
                    defaultValue: false,
                    disabled: (): boolean => {
                        return this.plugin.settings.scrollButtonsEnabled === false;
                    },
                },
                onChange: (): void => {
                    this.setup();
                },
            },
            {
                name: "Button position",
                desc: "Moves the buttons in the note.",
                control: {
                    type: "dropdown",
                    key: "scrollButtonsPosition",
                    defaultValue: "top",
                    options: {
                        top: "Top",
                        bottom: "Bottom",
                    },
                    disabled: (): boolean => {
                        return this.plugin.settings.scrollButtonsEnabled === false;
                    },
                },
                visible: (): boolean => {
                    return !this.plugin.settings.scrollButtonsCustomCssEnabled;
                },
                onChange: (): void => {
                    this.setup();
                },
            },
            {
                name: "Button opacity",
                control: {
                    type: "slider",
                    key: "scrollButtonsOpacity",
                    defaultValue: 80,
                    min: 0,
                    max: 100,
                    step: 5,
                    displayFormat: (value: number): string => `${value}%`,
                    disabled: (): boolean => {
                        return this.plugin.settings.scrollButtonsEnabled === false;
                    },
                },
                visible: (): boolean => {
                    return !this.plugin.settings.scrollButtonsCustomCssEnabled;
                },
                onChange: (): void => {
                    this.setup();
                },
            },
            {
                name: "Button CSS",
                desc: "Selectors:\n.scrolling-overlay-button-container,\n.scrolling-overlay-button",
                control: {
                    type: "textarea",
                    key: "scrollButtonsCss",
                    defaultValue: DEFAULT_BUTTON_CSS,
                    disabled: (): boolean => {
                        return this.plugin.settings.scrollButtonsEnabled === false;
                    },
                },
                visible: (): boolean => {
                    return this.plugin.settings.scrollButtonsCustomCssEnabled;
                },
                onChange: (): void => {
                    this.setup();
                },
            },
        ],
    } as const satisfies FeatureSettingsDefinition;

    private plugin!: ScrollingPlugin;
    private leaves: Set<WorkspaceLeaf> = new Set();
    private buttonContainers: Set<HTMLElement> = new Set();
    private styleSheet: CSSStyleSheet | null = null;
    private smoothScrollFrame: number | null = null;
    private smoothScrollAbort: (() => void) | null = null;

    public onload(plugin: ScrollingPlugin): void {
        this.plugin = plugin;
        this.plugin.events.onLayoutReady(this.setup.bind(this));
        this.plugin.events.onLeafChange(this.leafChangeHandler.bind(this));
    }

    public onunload(): void {
        this.cleanup();
    }

    public setup(): void {
        this.clearButtons();
        this.removeStyleEl();

        if (!this.plugin.settings.scrollButtonsEnabled) {
            this.plugin.disableStyleClass(["scrolling-overlay-buttons-top", "scrolling-overlay-custom-css"]);
            this.plugin.removeStyleProperty("--scrolling-button-opacity");
            return;
        }

        if (this.plugin.settings.scrollButtonsCustomCssEnabled) {
            this.plugin.enableStyleClass("scrolling-overlay-custom-css");
            this.plugin.disableStyleClass("scrolling-overlay-buttons-top");
            this.plugin.removeStyleProperty("--scrolling-button-opacity");
            const css = this.plugin.settings.scrollButtonsCss;
            if (css) {
                this.styleSheet = new CSSStyleSheet();
                this.styleSheet.replaceSync(css);
                const doc = this.plugin.getMainDoc();
                doc.adoptedStyleSheets = [...doc.adoptedStyleSheets, this.styleSheet];
            }
        } else {
            this.plugin.disableStyleClass("scrolling-overlay-custom-css");
            if (this.plugin.settings.scrollButtonsPosition === "top") {
                this.plugin.enableStyleClass("scrolling-overlay-buttons-top");
            } else {
                this.plugin.disableStyleClass("scrolling-overlay-buttons-top");
            }
            this.plugin.setStyleProperty(
                "--scrolling-button-opacity",
                String(this.plugin.settings.scrollButtonsOpacity / 100),
            );
        }

        this.plugin.app.workspace.iterateRootLeaves((leaf) => {
            this.initLeaf(leaf);
        });
    }

    private removeStyleEl(): void {
        if (this.styleSheet) {
            const doc = this.plugin.getMainDoc();
            doc.adoptedStyleSheets = doc.adoptedStyleSheets.filter(s => s !== this.styleSheet);
            this.styleSheet = null;
        }
    }

    private leafChangeHandler(view: MarkdownView): void {
        if (!this.plugin.settings.scrollButtonsEnabled) {
            return;
        }

        if (view.leaf) {
            this.initLeaf(view.leaf);
            return;
        }

        const activeView = this.plugin.app.workspace.getActiveViewOfType(MarkdownView);
        if (activeView && activeView.leaf) {
            this.initLeaf(activeView.leaf);
        }
    }

    private initLeaf(leaf: WorkspaceLeaf): void {
        if (!(leaf.view instanceof MarkdownView)) {
            return;
        }

        if (!this.leaves.has(leaf)) {
            this.leaves.add(leaf);
            this.initView(leaf.view);
        }
    }

    private initView(view: MarkdownView): void {
        const buttonContainer = view.containerEl.createDiv({
            cls: "scrolling-overlay-button-container",
        });
        this.buttonContainers.add(buttonContainer);

        this.createButton(buttonContainer, "arrow-up", this.scrollToTop.bind(this, view));
        this.createButton(buttonContainer, "arrow-down", this.scrollToBottom.bind(this, view));
    }

    private createButton(buttonContainer: Element, icon: string, callback: () => void): void {
        const button = buttonContainer.createEl("button", { cls: "scrolling-overlay-button" });
        button.addEventListener("click", callback);
        setIcon(button, icon);
    }

    private scrollToTop(view: MarkdownView): void {
        this.scrollTo(view, 0);
    }

    private scrollToBottom(view: MarkdownView): void {
        this.scrollTo(view, 1000000000);
    }

    private scrollTo(view: MarkdownView, pos: number): void {
        this.cancelSmoothScroll();

        const scroller = this.getScroller(view);
        const startTop = scroller?.scrollTop ?? 0;

        this.jumpTo(view, pos);

        if (!this.plugin.settings.scrollButtonsSmooth || !scroller) {
            return;
        }

        // Runs after the jump's own correction frame, so the lazily rendered
        // views have settled and `scrollTop` holds the real target.
        window.requestAnimationFrame(() => {
            this.animateEnding(scroller, startTop);
        });
    }

    private jumpTo(view: MarkdownView, pos: number): void {
        if (view.getMode() === "source") {
            view.currentMode.applyScroll(pos);
        } else {
            const scroller = view.contentEl.getElementsByClassName("markdown-preview-view")[0];
            if (scroller) {
                scroller.scrollTo({ top: pos });
                window.requestAnimationFrame(() => {
                    scroller.scrollTo({ top: pos });
                });
            }
        }
    }

    private getScroller(view: MarkdownView): Element | null {
        const selector = view.getMode() === "source" ? ".cm-scroller" : ".markdown-preview-view";
        return view.contentEl.querySelector(selector);
    }

    /**
     * Steps back from the target by at most `SMOOTH_SCROLL_DISTANCE` of the
     * viewport (towards where the scroll started), then eases out into the target.
     * Only the ending is animated, so long notes do not take long to traverse.
     */
    private animateEnding(scroller: Element, startTop: number): void {
        const target = scroller.scrollTop;
        const traveled = target - startTop;
        const distance = Math.min(Math.abs(traveled), scroller.clientHeight * SMOOTH_SCROLL_DISTANCE);
        if (distance < 1) {
            return;
        }

        const from = target - Math.sign(traveled) * distance;
        scroller.scrollTop = from;

        const abort = (): void => this.cancelSmoothScroll();
        scroller.addEventListener("wheel", abort, { once: true, passive: true });
        scroller.addEventListener("touchstart", abort, { once: true, passive: true });
        this.smoothScrollAbort = (): void => {
            scroller.removeEventListener("wheel", abort);
            scroller.removeEventListener("touchstart", abort);
        };

        const startTime = performance.now();
        const step = (now: number): void => {
            const t = Math.min(1, (now - startTime) / SMOOTH_SCROLL_DURATION);
            const eased = 1 - Math.pow(1 - t, 3);
            scroller.scrollTop = from + (target - from) * eased;

            if (t < 1) {
                this.smoothScrollFrame = window.requestAnimationFrame(step);
            } else {
                this.cancelSmoothScroll();
            }
        };
        this.smoothScrollFrame = window.requestAnimationFrame(step);
    }

    private cancelSmoothScroll(): void {
        if (this.smoothScrollFrame !== null) {
            window.cancelAnimationFrame(this.smoothScrollFrame);
            this.smoothScrollFrame = null;
        }
        this.smoothScrollAbort?.();
        this.smoothScrollAbort = null;
    }

    private clearButtons(): void {
        for (const leaf of this.leaves) {
            if (leaf.view && leaf.view.containerEl) {
                const containers = leaf.view.containerEl.findAll(
                    ".scrolling-overlay-button-container",
                );
                for (const el of containers) {
                    el.remove();
                }
            }
        }
        this.leaves.clear();

        for (const container of this.buttonContainers) {
            container.remove();
        }
        this.buttonContainers.clear();
    }

    private cleanup(): void {
        this.cancelSmoothScroll();
        this.clearButtons();
        this.removeStyleEl();
        this.plugin.disableStyleClass(["scrolling-overlay-buttons-top", "scrolling-overlay-custom-css"]);
        this.plugin.removeStyleProperty("--scrolling-button-opacity");
    }
}
