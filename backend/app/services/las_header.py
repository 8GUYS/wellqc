"""
LAS Header Section Parser (Items 19, 31, 32).
Parses raw ~WELL and ~CURVE sections into structured lines (mnemonic, unit, value, description)
with zero invented defaults.
"""

from typing import Any, Dict, List
import re


# Strict LAS 2.0/3.0 rule (Item 31):
# Unit is the non-space text immediately after the first dot. If a space follows the dot, unit is empty.
def _parse_las_header_line(raw_line: str):
    dot_idx = raw_line.find(".")
    if dot_idx == -1:
        return None
    mnem = raw_line[:dot_idx].strip()
    if not mnem or " " in mnem:
        return None
    after_dot = raw_line[dot_idx + 1 :]
    colon_idx = after_dot.rfind(":")
    if colon_idx == -1:
        val_part = after_dot
        desc = ""
    else:
        val_part = after_dot[:colon_idx]
        desc = after_dot[colon_idx + 1 :].strip()

    # Unit starts right at index 0 of after_dot (no leading spaces!) up to the first whitespace
    if val_part and not val_part[0].isspace():
        parts = val_part.split(None, 1)
        unit = parts[0].strip()
        val = parts[1].strip() if len(parts) > 1 else ""
    else:
        unit = ""
        val = val_part.strip()

    return mnem, unit, val, desc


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

        parsed_line = _parse_las_header_line(raw_line)
        if not parsed_line:
            continue
        mnem, unit, val, desc = parsed_line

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
                elif key in ("BASN", "BASIN"):
                    well_meta["basin"] = val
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
