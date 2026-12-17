"""What the screens show. ui.py draws this and knows no rules; flow.py fills it, or sample.py with sample data."""
from __future__ import annotations

from dataclasses import dataclass, field


@dataclass
class Shot:
    name: str
    status: str                  # new, working, problems, ready, broken
    fix: bool = False
    notes: list = field(default_factory=lambda: ['', ''])
    marks: int = 0
    problem: list | None = None  # why it cannot be opened
    job: object = None           # jobs.Job


@dataclass
class Person:
    object: str                  # the character's root object
    name: str = ''               # who it is in the video, in the tasker's words
    kind: str = 'standard'       # standard, rebuilt, kept
    frame: int | None = None     # where most of them is in the picture


@dataclass
class Model:
    local: dict = field(default_factory=dict)
    inventory: list = field(default_factory=list)
    drawer: str = ''
    peek: str = ''
    resume: str = ''
    preview_info: str = ''
    stats: dict = field(default_factory=dict)
    step: int = 1
    reached: int = 1             # steps that can be opened
    shots: list = field(default_factory=list)
    shot: int = 0
    saved: str = ''
    unsaved: bool = False        # the last try to save failed
    first: bool = False          # the practice shot is offered
    practice: bool = False       # it is open
    unfit: list = field(default_factory=list)     # start-up tests that failed
    zips: list = field(default_factory=list)      # ZIPs that could not be unpacked
    cut: list = field(default_factory=list)       # shots whose check was cut off
    uploads: list = field(default_factory=list)   # finished ZIPs not yet marked as uploaded (upload.waiting)
    copied_zip: str = ''                          # the ZIP just put on the clipboard
    drives: list = field(default_factory=list)    # USB sticks plugged in (upload.drives), looked at with the list
    handed: str = ''                              # what the last copy to a USB stick did, for the tasker
    shown: bool = False                           # Show me was pressed for the open card (the practice guide waits for it)
    zoomed: bool = False                          # the camera view is zoomed in on a problem
    flash: tuple | None = None                    # (point in the world, time) of the part Show me points at
    no_auto_side: bool = False                    # the tasker closed Side by side on a problem: it does not open by itself again
    trouble: dict | None = None                   # {'text', 'details'}: why the last thing did not work
    ready: dict = field(default_factory=dict)     # the rows of Prepare: key -> good, warn, bad
    lacks: list = field(default_factory=list)     # what the starter file does not have: keys of texts
    length: list | None = None                    # [frames of the starter, of the video] when they differ
    asked: int = 0                                # the person asked about
    people: list = field(default_factory=list)
    report: dict | None = None                    # the checker's raw report
    result: dict | None = None                    # the last check: outcome, score, left_out, zip
    stale: bool = False                           # the work changed since
    checked_stamp: dict | None = None
    issues: bool = False                         # problem list within Fix
    cancelled: bool = False
    cards: list = field(default_factory=list)
    card: int = 0
    open: str = ''                                # '', 'how', 'details'
    page: str = ''                                # the open page of Work: feet, pin, walk, ready, lines ...
    said: tuple | None = None                     # (key of texts, values): what the last press did
    thing: str = ''                               # the part of the room being worked on
    copied: tuple | None = None                   # (pose, frame)
    preview: object = None                        # fixes.Preview: a change not decided on yet
    compare: dict | None = None                   # {'frames', 'signs', 'i', 'check'}: looking at the poses one by one
    looking: str = 'over'                         # over, beside, lines
    lines: dict | None = None                     # {'lines', 'dots'} in the picture, to match the camera
    clip: dict | None = None                      # contact_fixes.describe: the body inside a thing the clipping page shows
    placing: str = ''                             # thing, person, walk: the next click on the floor puts it there
    holding: bool = False                         # a handle is being dragged
    known: dict = field(default_factory=dict)     # everyone there was, so that undo can bring a person back
    quick: dict | None = None                     # the cards are from a quick check; after a fix {'card', 'left', 'before', 'after'}
    quick_stamp: dict | None = None
    full: dict | None = None                      # the last full report while a quick one is shown
    progress: dict | None = None                  # {'kind', 'stage', 'n', 'of', 'done', 'total', 'seconds'}
    help: bool = False                            # the Help page is open
    helped: str = ''                              # the help file just made (its name)
    updates: list = field(default_factory=list)   # update files found: {'name', 'version', 'text' (why not usable) or None, 'new'}
    previous: str = ''                            # the version "Go back" returns to
    restart: str = ''                             # an update or a going back was done: the version to start again in

    @property
    def showing_cards(self):
        return (self.step == 4 and not self.quick) or (self.step == 3 and self.issues)

    @property
    def current(self):
        return self.shots[self.shot] if self.shots else None

    @property
    def to_fix(self):
        return [c for c in self.cards if c.level == 'fail']

    def same_names(self):
        names = [p.name.casefold() for p in self.people if p.name]
        return len(names) != len(set(names))

    def all_named(self):
        return all(p.name for p in self.people) and not self.same_names()

    def names(self):
        return {p.object: p.name for p in self.people if p.name}


now = Model()
