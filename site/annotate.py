"""Marks the website's pages so Chris can change their words at /edit. Standard library only.

    python3 site/annotate.py          (from the repo root; run it after changing or adding a page in site/public)

Every piece of text gets a data-k="name" and every removable block (a section, a figure, a list item, the header, the
footer, a nav) a data-r="name", written into the page files themselves. A name is made once, from the element and its
words at that moment, and then stays: a page that already has names keeps them, so Chris's saved edits keep finding
their place when the page is changed by hand. It also writes site/copy.json, which the Worker reads: the names that
may be changed or removed, each one's words as the page has them, and the pages the editor's menu lists.

The same rules as cristianbagrin.com's (its site/pagekit.py): a piece of text is the outermost element that holds words
of its own; scripts, styles, buttons and drawings are left alone.
"""
import hashlib
import json
import re
from html.parser import HTMLParser
from pathlib import Path

HERE = Path(__file__).parent
PUBLIC = HERE / "public"
PAGES = [("Home", "/", "index.html"), ("Privacy", "/privacy", "privacy.html"), ("Not found", "/404", "404.html")]

VOID = {"area", "base", "br", "col", "embed", "hr", "img", "input", "link", "meta", "source", "track", "wbr"}
SKIP = {"script", "style", "head", "title", "button", "svg", "noscript", "template", "picture", "label"}
BLOCKS = {"section", "figure", "li", "blockquote", "header", "footer", "nav"}
# Drawings made of text that are pictures, not words to edit: the pause screen and the two panels.
SKIP_CLASSES = {"pause-screen", "panel", "flip-bar"}


class Scan(HTMLParser):
    def __init__(self, doc):
        super().__init__(convert_charrefs=False)
        self.starts = [0]
        for line in doc.split("\n")[:-1]:
            self.starts.append(self.starts[-1] + len(line) + 1)
        self.stack, self.found, self.in_body = [], [], False

    def at(self):
        line, col = self.getpos()
        return self.starts[line - 1] + col

    def handle_starttag(self, tag, attrs):
        start = self.at()
        text = self.get_starttag_text()
        if tag == "body":
            self.in_body = True
        if tag in VOID or text.endswith("/>"):
            return
        attrs = dict(attrs)
        skip = tag in SKIP or bool(set((attrs.get("class") or "").split()) & SKIP_CLASSES) or any(p["skip"] for p in self.stack[-1:])
        el = {"tag": tag, "attrs": attrs, "open": start, "open_end": start + len(text), "text": False, "kids": [], "skip": skip}
        if self.stack:
            self.stack[-1]["kids"].append(el)
        self.stack.append(el)
        self.found.append(el)

    def handle_endtag(self, tag):
        pos = self.at()
        for i in range(len(self.stack) - 1, -1, -1):
            if self.stack[i]["tag"] == tag:
                for el in self.stack[i:]:
                    el["close"] = pos
                del self.stack[i:]
                return

    def handle_data(self, data):
        if self.stack and data.strip() and self.in_body:
            self.stack[-1]["text"] = True

    def handle_entityref(self, name):
        self.handle_data("&")

    def handle_charref(self, name):
        self.handle_data("&")


def annotate(doc, page):
    """Returns the page with names added where they are missing, and {name: the element's inner html}."""
    scan = Scan(doc)
    scan.feed(doc)
    marks, texts = [], {}

    def inner(el):
        return doc[el["open_end"]:el.get("close", el["open_end"])]

    def name(prefix, el):
        base = prefix + hashlib.sha1((page + "|" + el["tag"] + "|" + inner(el)).encode()).hexdigest()[:8]
        n = 1
        key = base
        while key in used:
            n += 1
            key = f"{base}-{n}"
        used.add(key)
        return key

    used = set(re.findall(r'data-[kr]="([^"]+)"', doc))

    def walk(el, inside_text):
        if el["skip"] or "close" not in el:
            return
        if el["tag"] in ("html", "body"):
            for kid in el["kids"]:
                walk(kid, inside_text)
            return
        if not inside_text and el["tag"] in BLOCKS and "data-r" not in el["attrs"]:
            marks.append((el["open_end"], f' data-r="{name("r", el)}"'))
        if not inside_text and el["text"]:
            key = el["attrs"].get("data-k")
            if not key:
                key = name("t", el)
                marks.append((el["open_end"], f' data-k="{key}"'))
            texts[key] = inner(el)
            inside_text = True
        for kid in el["kids"]:
            walk(kid, inside_text)

    for el in scan.found:
        if el["tag"] == "html":
            walk(el, False)
            break
    out = doc
    for pos, attr in sorted(marks, reverse=True):
        end = pos - 1  # the ">" of the start tag
        out = out[:end] + attr + out[end:]
    return out, texts


def main():
    texts, blocks = {}, set()
    for _, _, file in PAGES:
        path = PUBLIC / file
        doc = path.read_text(encoding="utf8")
        out, found = annotate(doc, file)
        clash = set(found) & set(texts)
        assert not clash, f"{file}: names used on another page too: {sorted(clash)}"
        texts.update(found)
        blocks.update(re.findall(r'data-r="([^"]+)"', out))
        if out != doc:
            path.write_text(out, encoding="utf8")
            print(f"{file}: named what was new")
    conf = {"mode": "rich", "keys": sorted(set(texts) | blocks), "texts": texts, "pages": [[label, url] for label, url, file in PAGES if file != "404.html"]}
    (HERE / "copy.json").write_text(json.dumps(conf, ensure_ascii=False, indent=1) + "\n", encoding="utf8")
    print(f"copy.json: {len(texts)} pieces of text on {len(PAGES)} pages")


if __name__ == "__main__":
    main()
