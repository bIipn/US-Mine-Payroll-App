import { act, type ReactElement } from 'react';

/**
 * A stand-in for a browser's document, enough for React to draw a page into, to take a press and to take what is
 * typed. The dashboard's tests run in Node, with no browser and no library that stands in for one, so a test that
 * has to press a button and read what the page says afterwards draws into this. It keeps the tree React builds, the
 * attributes it sets and the listeners it puts on the root, and nothing a page here does not use: no layout, no
 * styles, and no selectors but the ones the page's own lists ask for (`Ledger` in src/ui/kit.tsx).
 *
 * It is made for the tests of the pages, not for the pages: nothing in src imports it.
 */

type Listener = { type: string; capture: boolean; run: (event: unknown) => void };

class StandInNode {
  parentNode: StandInElement | null = null;
  childNodes: StandInNode[] = [];
  nodeValue: string | null = null;

  constructor(
    readonly nodeType: number,
    readonly nodeName: string,
    readonly ownerDocument: StandInDocument | null,
  ) {}

  get firstChild(): StandInNode | null {
    return this.childNodes[0] ?? null;
  }

  get lastChild(): StandInNode | null {
    return this.childNodes[this.childNodes.length - 1] ?? null;
  }

  get nextSibling(): StandInNode | null {
    const among = this.parentNode?.childNodes ?? [];
    return among[among.indexOf(this) + 1] ?? null;
  }

  get textContent(): string {
    return this.nodeType === 3 ? this.nodeValue ?? '' : this.childNodes.map((child) => child.textContent).join('');
  }

  set textContent(text: string) {
    if (this.nodeType === 3) {
      this.nodeValue = text;
      return;
    }
    for (const child of this.childNodes) child.parentNode = null;
    this.childNodes = [];
    if (text && this.ownerDocument) this.appendChild(this.ownerDocument.createTextNode(text));
  }

  appendChild<T extends StandInNode>(child: T): T {
    return this.insertBefore(child, null);
  }

  insertBefore<T extends StandInNode>(child: T, before: StandInNode | null): T {
    child.parentNode?.removeChild(child);
    const at = before ? this.childNodes.indexOf(before) : -1;
    if (at < 0) this.childNodes.push(child);
    else this.childNodes.splice(at, 0, child);
    child.parentNode = this as unknown as StandInElement;
    return child;
  }

  removeChild<T extends StandInNode>(child: T): T {
    const at = this.childNodes.indexOf(child);
    if (at >= 0) this.childNodes.splice(at, 1);
    child.parentNode = null;
    return child;
  }

  contains(other: StandInNode | null): boolean {
    for (let node = other; node; node = node.parentNode) if (node === this) return true;
    return false;
  }
}

class StandInElement extends StandInNode {
  readonly namespaceURI = 'http://www.w3.org/1999/xhtml';
  readonly attributes = new Map<string, string>();
  readonly style: Record<string, unknown> = {
    setProperty(this: Record<string, unknown>, name: string, value: string) {
      this[name] = value;
    },
  };
  readonly listeners: Listener[] = [];
  /** Nothing here is laid out: every width is none. */
  readonly offsetWidth = 0;
  readonly clientWidth = 0;
  /** What a field holds: React writes it, and `fill` does as someone typing would. */
  declare value?: string;
  /** Whether a box is ticked: React writes it, and `check` turns it over as a press of it would. */
  declare checked?: boolean;

  constructor(
    readonly tagName: string,
    ownerDocument: StandInDocument,
  ) {
    super(1, tagName, ownerDocument);
  }

  setAttribute(name: string, value: unknown): void {
    this.attributes.set(name.toLowerCase(), String(value));
  }

  removeAttribute(name: string): void {
    this.attributes.delete(name.toLowerCase());
  }

  getAttribute(name: string): string | null {
    return this.attributes.get(name.toLowerCase()) ?? null;
  }

  hasAttribute(name: string): boolean {
    return this.attributes.has(name.toLowerCase());
  }

  addEventListener(type: string, run: Listener['run'], options?: boolean | { capture?: boolean }): void {
    this.listeners.push({ type, run, capture: typeof options === 'boolean' ? options : !!options?.capture });
  }

  removeEventListener(type: string, run: Listener['run']): void {
    const at = this.listeners.findIndex((l) => l.type === type && l.run === run);
    if (at >= 0) this.listeners.splice(at, 1);
  }

  /** The focus is not followed: a test reads what is drawn, and presses by name. */
  focus(): void {}

  blur(): void {}

  scrollIntoView(): void {}

  get children(): StandInElement[] {
    return this.childNodes.filter((child): child is StandInElement => child instanceof StandInElement);
  }

  /** Every element under this one, in the order it is drawn. */
  get all(): StandInElement[] {
    return this.children.flatMap((child) => [child, ...child.all]);
  }

  get classList() {
    const names = () => (this.getAttribute('class') ?? '').split(/\s+/).filter(Boolean);
    const put = (list: string[]) => this.setAttribute('class', list.join(' '));
    return {
      contains: (name: string) => names().includes(name),
      remove: (name: string) => put(names().filter((n) => n !== name)),
      toggle: (name: string, on?: boolean) => {
        const has = names().includes(name);
        const want = on ?? !has;
        if (want !== has) put(want ? [...names(), name] : names().filter((n) => n !== name));
        return want;
      },
    };
  }

  /** A table row's cells, and how many columns a cell takes. */
  get cells(): StandInElement[] {
    return this.children.filter((child) => child.tagName === 'TD' || child.tagName === 'TH');
  }

  get colSpan(): number {
    return Number(this.getAttribute('colspan')) || 1;
  }

  /** A select's options. */
  get options(): StandInElement[] {
    return this.all.filter((el) => el.tagName === 'OPTION');
  }

  /**
   * The elements a selector finds: tag names, one after another for "inside", `:first-child`, and a comma for
   * "or". That is all the page's lists ask for.
   */
  querySelectorAll(selector: string): StandInElement[] {
    const found = new Set<StandInElement>();
    for (const one of selector.split(',')) {
      let among: StandInElement[] = [this];
      for (const step of one.trim().split(/\s+/)) {
        const [tag, pseudo] = step.split(':');
        among = among
          .flatMap((el) => el.all)
          .filter((el) => el.tagName === tag.toUpperCase() && (pseudo !== 'first-child' || el.parentNode?.children[0] === el));
      }
      for (const el of among) found.add(el);
    }
    return this.all.filter((el) => found.has(el));
  }
}

class StandInDocument extends StandInNode {
  readonly body: StandInElement;
  readonly documentElement: StandInElement;
  title = '';
  readonly visibilityState = 'visible';
  /** A browser that tells a page of every keystroke in a field, which is how React hears what is typed. */
  readonly oninput = null;
  /** What React asks the window of its document for, before and after it draws. */
  readonly defaultView: { document: StandInDocument; HTMLIFrameElement: new () => unknown };

  constructor() {
    super(9, '#document', null);
    this.documentElement = new StandInElement('HTML', this);
    this.body = new StandInElement('BODY', this);
    this.appendChild(this.documentElement).appendChild(this.body);
    this.defaultView = { document: this, HTMLIFrameElement: class {} };
  }

  get activeElement(): StandInElement {
    return this.body;
  }

  createElement(tag: string): StandInElement {
    return new StandInElement(tag.toUpperCase(), this);
  }

  createElementNS(_namespace: string, tag: string): StandInElement {
    return this.createElement(tag);
  }

  createTextNode(text: string): StandInNode {
    const node = new StandInNode(3, '#text', this);
    node.nodeValue = text;
    return node;
  }

  getElementById(id: string): StandInElement | null {
    return this.documentElement.all.find((el) => el.getAttribute('id') === id) ?? null;
  }

  addEventListener(): void {}

  removeEventListener(): void {}
}

const tidy = (text: string) => text.replace(/\s+/g, ' ').trim();

/** What a part of the page says, read as a page is: one thing after another, with a space where one element ends. */
const read = (node: StandInNode): string => (node.nodeType === 3 ? node.nodeValue ?? '' : node.childNodes.map((child) => (child.nodeType === 3 ? read(child) : ` ${read(child)} `)).join(''));

/** What a button or a label is called: its own words, as a screen reader runs them together. */
const named = (el: StandInElement) => tidy(el.textContent);

/** A page drawn into the stand-in document, to read, to press and to type into. */
export interface Drawn {
  /** Everything the page says now. */
  text: () => string;
  /** What the buttons are called, in the order they are drawn. */
  buttons: () => string[];
  /**
   * Press the button called exactly this, and wait for what the press starts: the writes it makes and what the page
   * draws after them. A button that sends a form sends it. It fails when no button is called this, when more than
   * one is, or when the button cannot be pressed.
   */
  press: (name: string) => Promise<void>;
  /** Type into the field with this label, in place of what it holds. */
  fill: (label: string, text: string) => Promise<void>;
  /** What the field with this label holds. */
  field: (label: string) => string;
  /**
   * Press the box with this label, as someone ticking it does: it is ticked, or unticked when it was, and the page
   * hears the click. It fails when no box is labelled this, when more than one is, or when the box cannot be pressed.
   */
  check: (label: string) => Promise<void>;
  /** Take the page off the stand-in document, and the document out of the way. */
  close: () => Promise<void>;
}

/** What a page asks its browser for, put in place while it is drawn and put back after. */
const BROWSER = ['window', 'document', 'location', 'IS_REACT_ACT_ENVIRONMENT'] as const;

/** Until everything a press started has run: promises only, since a stand-in server answers without a timer. */
const settled = () => new Promise<void>((done) => setTimeout(done, 0));

/**
 * Draw a page into a stand-in document. The page's own code asks the browser for its document and its address
 * (the tab's title, the part of the address after #), so those are in place while the page is drawn. React looks
 * at the browser it is in once, when it is first loaded, so it is loaded here, with the stand-in already there.
 */
export async function drawIn(page: () => ReactElement): Promise<Drawn> {
  const doc = new StandInDocument();
  const scope = globalThis as unknown as Record<string, unknown>;
  const before = BROWSER.map((key) => [key, scope[key]] as const);
  scope.window ??= globalThis;
  scope.document = doc;
  scope.location = { hash: '' };
  scope.IS_REACT_ACT_ENVIRONMENT = true;
  const { createRoot } = await import('react-dom/client');

  const container = doc.body.appendChild(doc.createElement('div'));
  const root = createRoot(container as unknown as Element);
  await act(async () => {
    root.render(page());
    await settled();
  });

  /** Tell React of something done to an element: it hears everything at the root it draws into, on the way down and on the way back up. */
  const tell = (type: string, target: StandInElement, more: object = {}) => {
    const event = {
      type, target, currentTarget: null, bubbles: true, cancelable: true, defaultPrevented: false, isTrusted: true, timeStamp: Date.now(), eventPhase: 3,
      preventDefault() {
        this.defaultPrevented = true;
      },
      stopPropagation() {},
      ...more,
    };
    for (const capture of [true, false]) for (const l of [...container.listeners]) if (l.type === type && l.capture === capture) l.run(event);
    return event;
  };
  const CLICK = {
    view: null, detail: 1, button: 0, buttons: 0, relatedTarget: null, screenX: 0, screenY: 0, clientX: 0, clientY: 0, pageX: 0, pageY: 0, movementX: 0, movementY: 0,
    ctrlKey: false, shiftKey: false, altKey: false, metaKey: false, getModifierState: () => false,
  };
  const buttons = () => container.all.filter((el) => el.tagName === 'BUTTON');
  const fieldOf = (label: string) => {
    const labels = container.all.filter((el) => el.tagName === 'LABEL' && named(el) === label);
    const field = labels.length === 1 ? doc.getElementById(labels[0].getAttribute('for') ?? '') : null;
    if (!field) throw new Error(`${labels.length} fields are labelled “${label}”.`);
    return field;
  };

  return {
    text: () => tidy(read(container)),
    buttons: () => buttons().map(named),
    press: async (name) => {
      const called = buttons().filter((button) => named(button) === name);
      if (called.length !== 1) throw new Error(`${called.length} buttons are called “${name}”. The buttons: ${buttons().map(named).join(' | ')}`);
      const [button] = called;
      if (button.hasAttribute('disabled')) throw new Error(`“${name}” cannot be pressed: it is disabled.`);
      await act(async () => {
        const click = tell('click', button, CLICK);
        // A button that sends its form does so unless the press was turned away.
        let form = button.getAttribute('type') === 'submit' ? button.parentNode : null;
        while (form && form.tagName !== 'FORM') form = form.parentNode;
        if (form && !click.defaultPrevented) tell('submit', form, { submitter: button });
        await settled();
      });
    },
    fill: async (label, text) => {
      const field = fieldOf(label);
      await act(async () => {
        field.value = text;
        tell('input', field);
        await settled();
      });
    },
    field: (label) => fieldOf(label).value ?? '',
    check: async (label) => {
      // A box is labelled by the label it sits in.
      const boxes = container.all.filter((el) => el.tagName === 'LABEL' && named(el) === label).flatMap((el) => el.all.filter((inner) => inner.tagName === 'INPUT'));
      if (boxes.length !== 1) throw new Error(`${boxes.length} boxes are labelled “${label}”.`);
      const [box] = boxes;
      if (box.hasAttribute('disabled')) throw new Error(`“${label}” cannot be pressed: it is disabled.`);
      await act(async () => {
        // A browser turns the box over first, then tells the page of the click.
        box.checked = !box.checked;
        tell('click', box, CLICK);
        await settled();
      });
    },
    close: async () => {
      await act(async () => {
        root.unmount();
        await settled();
      });
      for (const [key, value] of before) {
        if (value === undefined) delete scope[key];
        else scope[key] = value;
      }
    },
  };
}
