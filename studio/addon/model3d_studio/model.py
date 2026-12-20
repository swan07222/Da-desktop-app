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
    # the list and the session (kept from shot to shot)
    help_contents: list = field(default_factory=list)  # what the help file would hold, shown on Help
    incoming: list = field(default_factory=list)  # jobs.Job of read-only copies the app put in jobs/.incoming
    hand_failed: str | None = None                # the package (or '*') whose copy to a USB stick failed: its button says Try again
    picked: bool = False                          # the tasker chose a shot in the list: it is not put in order again
    listed: object = None                         # the shots list the order was made for
    still: tuple | None = None                    # (package, icon, seconds): the chosen shot's picture in the list
    requested: object = None                      # the job whose picture is being made
    favorites: list = field(default_factory=list)
    recent: list = field(default_factory=list)
    record_effort: bool = False                   # the tasker agreed to time their edits (desk)
    effort: dict = field(default_factory=dict)
    copied_card: str | None = None                # the card whose details were just copied
    show_others: bool = False                     # the "other notes" of the problem list are open
    staged: tuple | None = None                   # (models import, facts): a model waiting to be accepted
    upload_state: dict = field(default_factory=dict)  # package -> what upload.py says about its ZIP, read when the list is (see flow.refresh)
    # the open shot (reset_shot puts them back for each shot)
    motion_review: dict | None = None
    resume_at: object = None
    inspecting: bool = False                      # an earlier version or the original is open to look at, not to change
    edit_clock: tuple | None = None
    actors: list = field(default_factory=list)
    drawer: str = ''
    restore_fix: tuple | None = None              # (the file before the fix, quick stamp): "Undo fix"
    last_offset: object = None
    anchor: tuple = (None, None)
    invalid_line: object = None
    wipe: bool = False
    wipe_frame: int | None = None
    wipe_image: object = None
    old_opacity: float | None = None
    reference: tuple | None = None
    mark: object = None
    trail: list = field(default_factory=list)
    support: str = ''
    pins: dict = field(default_factory=dict)
    landmarks: list = field(default_factory=list)
    measure: dict = field(default_factory=dict)
    focus: object = None
    last_view: object = None
    play_range: object = None
    neighbors: tuple | None = None
    unknown_people: list = field(default_factory=list)
    unsupported: list = field(default_factory=list)
    video_identity: str = ''
    placing_on: str = ''
    footprint: str = ''

    SHOT = ('motion_review', 'resume_at', 'inspecting', 'edit_clock', 'actors', 'drawer', 'preview_info', 'restore_fix', 'last_offset', 'anchor', 'invalid_line',
            'wipe', 'wipe_frame', 'wipe_image', 'old_opacity', 'reference', 'mark', 'trail', 'support', 'pins', 'landmarks', 'measure', 'focus',
            'last_view', 'play_range', 'neighbors', 'unknown_people', 'unsupported', 'video_identity', 'placing_on', 'footprint', 'inventory',
            'copied_card', 'show_others', 'page', 'thing', 'said', 'preview', 'compare', 'lines', 'clip', 'copied', 'placing', 'holding',
            'card', 'cards', 'open', 'quick', 'quick_stamp', 'full', 'report', 'result', 'checked_stamp', 'stale', 'issues', 'cancelled',
            'people', 'known', 'asked', 'ready', 'lacks', 'length', 'shown', 'zoomed', 'flash', 'no_auto_side', 'local')

    def reset_shot(self):
        """Everything about one shot back to how a new Model has it, so that nothing of the last shot shows on the next"""
        fresh = Model()
        for name in self.SHOT:
            setattr(self, name, getattr(fresh, name))

    @property
    def open_card(self):
        """The card shown, or None when there is none (a stale index after the cards changed)"""
        return self.cards[self.card] if 0 <= self.card < len(self.cards) else None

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
