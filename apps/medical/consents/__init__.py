"""Original clinic-review texts. Neither a decision by a patient nor the regulated invasive form."""

from typing import NamedTuple


class Profile(NamedTuple):
    scope: str
    purpose: str
    procedure: str
    risks: str
    alternatives: str
    delay: str
    follow_up: str
