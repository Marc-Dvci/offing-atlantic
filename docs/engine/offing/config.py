"""Where the data lie, and the credit every answer carries."""

import os
from pathlib import Path

EDITO_CREDIT = "Generated using the EDITO service of the European Union"


def data_dir() -> Path:
    return Path(os.environ.get("OFFING_DATA", "/data"))
