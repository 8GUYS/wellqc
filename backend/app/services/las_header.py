"""
LAS Header Section Parser (Items 19, 31, 32).
Parses raw ~WELL and ~CURVE sections into structured lines (mnemonic, unit, value, description)
with zero invented defaults.
"""

from typing import Any, Dict, List
import re


_LAS_LINE_RE = re.compile(r"^\s*([^.\s]+)\s*\.\s*([^\s:]*)\s*(.*?)\s*:\s*(.*)$")


def parse_header_sections(raw_header: str) -> Dict[str, Any]:
    well_lines: List[Dict[str, str]] = []
    curve_lines: List[Dict[str, str]] = []
    well_meta: Dict[str, str] = {}

    if not raw_header:
        return {"wellLines": well_lines, "curveLines": curve_lines, "wellMeta": well_meta}

    section = ""
    for raw_line in raw_header.splitlines():
        stripped = raw_line.strip()
        if not stripped or stripped.startswith("#"):
            continue
        if stripped.startswith("~"):
            upper = stripped.upper()
            if upper.startswith("~W"):
                section = "WELL"
            elif upper.startswith("~C"):
                section = "CURVE"
            elif upper.startswith("~A"):
                break
            else:
                section = "OTHER"
            continue

        if section not in ("WELL", "CURVE"):
            continue

        m = _LAS_LINE_RE.match(raw_line)
        if not m:
            continue
        mnem = m.group(1).strip()
        unit = m.group(2).strip()
        val = m.group(3).strip()
        desc = m.group(4).strip()

        if section == "WELL":
            well_lines.append({
                "mnemonic": mnem,
                "unit": unit,
                "value": val,
                "description": desc,
            })
            key = mnem.upper()
            if val:
                if key == "COMP":
                    well_meta["company"] = val
                elif key == "FLD":
                    well_meta["field"] = val
                elif key == "SRVC":
                    well_meta["serviceCompany"] = val
                elif key == "LOC":
                    well_meta["location"] = val
                elif key == "STAT":
                    well_meta["state"] = val
                elif key in ("UWI", "API"):
                    well_meta["uwi"] = val
                elif key == "DATE":
                    well_meta["logDate"] = val
                elif key == "WELL":
                    well_meta["wellName"] = val
        elif section == "CURVE":
            curve_lines.append({
                "mnemonic": mnem,
                "unit": unit,
                "value": val,
                "description": desc,
            })

    return {
        "wellLines": well_lines,
        "curveLines": curve_lines,
        "wellMeta": well_meta,
    }
