"""The shop's own style catalog: the built-in cuts (consult/catalog.py) as the owner has
edited them, plus cuts the owner added, edited from the admin page.

Stored as one small JSON file beside the style photos' index, holding only what differs
from the built-in catalog, so improvements to the built-in cuts still come through:

    {"version": 1,
     "cuts": {"crew_cut": {"off": true}, "afro": {"on": true}, "quiff": {"name": "Textured quiff"}},
     "added": {"custom_low_crop": {"like": "french_crop", "name": "Low crop", ...}}}

A built-in cut the owner deleted is kept as {"deleted": true}: it's gone from the consult and
the admin list, and can be brought back as it was. A deleted cut of the owner's is gone.

The built-in catalog is long, so only the shop's own short list starts on (BaseCut.default_on);
the rest are there to turn on or to start a new cut from. A cut can be turned off (the
consult never picks it) or on, renamed, given new "Ask for" and
barber-notes text, and moved on the face dimensions the picks are scored on (how much
height, side width and so on it gives, -2 to +2). A new cut starts as a copy of a built-in
one ("like") and takes everything else from it: which textures hold it, which sides it
goes with, the hair it needs. Scoring is the same for every cut, so a new one is matched
to faces the same way as the built-in ones, with no change to the code.

Anything unreadable in the file is ignored rather than trusted, and if the file can't be
read at all the consult falls back to the built-in catalog.
"""

import logging
import re
from dataclasses import dataclass, replace
from typing import Protocol, get_args

from agent_service.consult.catalog import BASE_CUTS, BaseCut, Dimension

logger = logging.getLogger(__name__)

CATALOG_KEY = "styles/catalog.json"  # beside the photos' index, outside the public prefix
DIMENSIONS: tuple[Dimension, ...] = get_args(Dimension)
BUILT_IN = {cut.id: cut for cut in BASE_CUTS}
NAME_LENGTH = 40
ASK_FOR_LENGTH = 240
NOTES_LENGTH = 400
MAX_ADDED = 40
MIN_ON = 3  # the consult shows up to five picks; fewer than three on leaves it bare


class CatalogStore(Protocol):
    def load_catalog(self) -> dict: ...

    def save_catalog(self, catalog: dict) -> None: ...


class CatalogError(ValueError):
    """Something about an edit the owner can fix."""


@dataclass(frozen=True)
class CatalogCut:
    cut: BaseCut  # with the owner's edits
    on: bool
    custom: bool  # added by the owner, rather than built in
    like: str | None  # a custom cut's built-in starting point
    edited: bool  # a built-in cut the owner has changed


def _text(value: object, limit: int) -> str | None:
    return value.strip()[:limit] if isinstance(value, str) and value.strip() else None


def _effects(value: object) -> dict[Dimension, float] | None:
    """Effects from the file or a request: known dimensions, numbers, kept to -2..2 in
    half steps."""
    if not isinstance(value, dict):
        return None
    effects: dict[Dimension, float] = {}
    for dim in DIMENSIONS:
        n = value.get(dim)
        if isinstance(n, int | float) and not isinstance(n, bool):
            n = round(max(-2.0, min(2.0, float(n))) * 2) / 2
            if n:
                effects[dim] = n
    return effects


def _apply(base: BaseCut, entry: dict, cut_id: str | None = None) -> BaseCut:
    effects = _effects(entry.get("effects"))
    return replace(
        base,
        id=cut_id or base.id,
        name=_text(entry.get("name"), NAME_LENGTH) or base.name,
        ask_for=_text(entry.get("ask_for"), ASK_FOR_LENGTH) or base.ask_for,
        barber_notes=_text(entry.get("barber_notes"), NOTES_LENGTH) or base.barber_notes,
        effects=effects if effects is not None else base.effects,
    )


def _load(store: CatalogStore) -> dict:
    raw = store.load_catalog()
    raw = raw if isinstance(raw, dict) else {}
    cuts = raw.get("cuts") if isinstance(raw.get("cuts"), dict) else {}
    added = raw.get("added") if isinstance(raw.get("added"), dict) else {}
    return {
        "version": 1,
        "cuts": {k: v for k, v in cuts.items() if k in BUILT_IN and isinstance(v, dict)},
        "added": {
            k: v
            for k, v in added.items()
            if isinstance(v, dict) and v.get("like") in BUILT_IN and k not in BUILT_IN
        },
    }


def _on(base: BaseCut, entry: dict) -> bool:
    return entry.get("on") is True if not base.default_on else entry.get("off") is not True


def catalog(store: CatalogStore) -> list[CatalogCut]:
    """Every cut, on or off, but not deleted: the built-in ones in catalog order, then the
    added ones in the order they were added."""
    data = _load(store)
    out = []
    for base in BASE_CUTS:
        entry = data["cuts"].get(base.id, {})
        if entry.get("deleted") is True:
            continue
        out.append(
            CatalogCut(
                cut=_apply(base, entry),
                on=_on(base, entry),
                custom=False,
                like=None,
                edited=any(k in entry for k in ("name", "ask_for", "barber_notes", "effects")),
            )
        )
    for cut_id, entry in data["added"].items():
        out.append(
            CatalogCut(
                cut=_apply(BUILT_IN[entry["like"]], entry, cut_id),
                on=entry.get("off") is not True,
                custom=True,
                like=entry["like"],
                edited=False,
            )
        )
    return out


def deleted_cuts(store: CatalogStore) -> list[BaseCut]:
    """The built-in cuts the owner deleted, in catalog order: there to bring back."""
    data = _load(store)
    return [base for base in BASE_CUTS if data["cuts"].get(base.id, {}).get("deleted") is True]


def active_cuts(store: CatalogStore) -> tuple[BaseCut, ...]:
    """The cuts the consult picks from: those that are on. The built-in catalog if the
    shop's can't be read."""
    try:
        cuts = tuple(c.cut for c in catalog(store) if c.on)
    except Exception:
        logger.exception("reading the style catalog failed; using the built-in one")
        return BASE_CUTS
    return cuts or BASE_CUTS


def cut_ids(store: CatalogStore) -> set[str]:
    return {c.cut.id for c in catalog(store)}


def _check(store: CatalogStore, data: dict, cut_id: str, name: str | None) -> None:
    """Names stay unique, and enough cuts stay on, once `data` is saved."""
    store_view = _Snapshot(data)
    cuts = catalog(store_view)
    if name is not None:
        clash = [c for c in cuts if c.cut.id != cut_id and c.cut.name.lower() == name.lower()]
        if clash:
            raise CatalogError(f"There's already a style called {clash[0].cut.name}.")
    if sum(c.on for c in cuts) < MIN_ON:
        raise CatalogError(f"Keep at least {MIN_ON} styles on for the consult to pick from.")


class _Snapshot:
    def __init__(self, data: dict) -> None:
        self._data = data

    def load_catalog(self) -> dict:
        return self._data


def update_cut(
    store: CatalogStore,
    cut_id: str,
    *,
    on: bool,
    name: str,
    ask_for: str,
    barber_notes: str,
    effects: dict[str, float],
) -> None:
    """Save a cut as the owner edited it. For a built-in cut only what differs from the
    built-in version is kept, so "edited" means something and reverting a field by hand
    is the same as resetting it."""
    data = _load(store)
    fields = {
        "name": _text(name, NAME_LENGTH),
        "ask_for": _text(ask_for, ASK_FOR_LENGTH),
        "barber_notes": _text(barber_notes, NOTES_LENGTH),
    }
    if not fields["name"]:
        raise CatalogError("A style needs a name.")
    clean = _effects(effects) or {}
    if cut_id in BUILT_IN and data["cuts"].get(cut_id, {}).get("deleted") is not True:
        base = BUILT_IN[cut_id]
        entry: dict = {k: v for k, v in fields.items() if v and v != getattr(base, k)}
        if clean != {d: float(v) for d, v in base.effects.items() if v}:
            entry["effects"] = clean
        if on != base.default_on:
            entry["on" if on else "off"] = True
        data["cuts"][cut_id] = entry
        if not entry:
            data["cuts"].pop(cut_id)
    elif cut_id in data["added"]:
        like = data["added"][cut_id]["like"]
        data["added"][cut_id] = {
            "like": like,
            **{k: v for k, v in fields.items() if v},
            "effects": clean,
            **({"off": True} if not on else {}),
        }
    else:
        raise CatalogError("That style isn't in the catalog.")
    _check(store, data, cut_id, fields["name"])
    store.save_catalog(data)


def add_cut(
    store: CatalogStore,
    *,
    like: str,
    name: str,
    ask_for: str,
    barber_notes: str,
    effects: dict[str, float],
) -> str:
    """Add a cut of the owner's, starting from a built-in one; returns its id."""
    if like not in BUILT_IN:
        raise CatalogError("Pick a style to start from.")
    data = _load(store)
    if len(data["added"]) >= MAX_ADDED:
        raise CatalogError(f"You can add up to {MAX_ADDED} styles. Remove one first.")
    clean_name = _text(name, NAME_LENGTH)
    if not clean_name:
        raise CatalogError("A style needs a name.")
    slug = re.sub(r"[^a-z0-9]+", "_", clean_name.lower()).strip("_")[:30] or "style"
    cut_id, n = f"custom_{slug}", 2
    while cut_id in data["added"] or cut_id in BUILT_IN:
        cut_id, n = f"custom_{slug}_{n}", n + 1
    data["added"][cut_id] = {
        "like": like,
        "name": clean_name,
        **{
            k: v
            for k, v in {
                "ask_for": _text(ask_for, ASK_FOR_LENGTH),
                "barber_notes": _text(barber_notes, NOTES_LENGTH),
            }.items()
            if v
        },
        "effects": _effects(effects) or {},
    }
    _check(store, data, cut_id, clean_name)
    store.save_catalog(data)
    return cut_id


def delete_cut(store: CatalogStore, cut_id: str) -> None:
    """Delete a cut: one of the owner's is gone; a built-in one is gone from the consult and
    the list until it's brought back (reset_cut)."""
    data = _load(store)
    if cut_id in data["added"]:
        data["added"].pop(cut_id)
    elif cut_id in BUILT_IN and data["cuts"].get(cut_id, {}).get("deleted") is not True:
        data["cuts"][cut_id] = {"deleted": True}
    else:
        raise CatalogError("That style isn't in the catalog.")
    _check(store, data, cut_id, None)
    store.save_catalog(data)


def reset_cut(store: CatalogStore, cut_id: str) -> None:
    """Put a built-in cut back as it was (on or off as it started), deleted or not."""
    if cut_id not in BUILT_IN:
        raise CatalogError("Only a built-in style can be put back.")
    data = _load(store)
    data["cuts"].pop(cut_id, None)
    name = BUILT_IN[cut_id].name
    _check(store, data, cut_id, name)
    store.save_catalog(data)
