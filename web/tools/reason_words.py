"""Writes tickrweb/reason_words.json: the sentences for the causes the bot writes itself
(`<field>` with `<field>_codes`, api/reasons.py in tickr-bot), in English and Spanish, as the apps
show them. The sentences are the apps' own (tickr-ios apps/scripts/kit_reason_strings.py, group
ProseReason), so the site and the apps word a cause alike.

    python3 web/tools/reason_words.py <path to kit_reason_strings.py> <tickr-ios commit>

Run it again after that list changes in tickr-ios, and commit the JSON. A code may have several
sentences, one per shape the bot writes it in; the page uses the first whose values were all sent.
"""

import importlib.util
import json
import re
import sys
from pathlib import Path

OUT = Path(__file__).resolve().parents[1] / "tickrweb" / "reason_words.json"
GROUP = "ProseReason"  # the causes the API writes itself (`<field>_codes`)
PARAM = re.compile(r"\{(\w+)(?:#[^}]*)?\}")


def main(source, commit):
    spec = importlib.util.spec_from_file_location("kit_reason_strings", source)
    kit = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(kit)
    [items] = [g[3] for g in kit.GROUPS if g[0] == GROUP]
    codes = {}
    for code, en, es, *_variant in items:
        names = list(dict.fromkeys(PARAM.findall(en)))
        assert set(PARAM.findall(es)) == set(names), code
        codes.setdefault(code, []).append({"names": names, "en": en, "es": es})
    data = {"source": f"tickr-ios apps/scripts/kit_reason_strings.py at {commit}", "codes": codes}
    OUT.write_text(json.dumps(data, ensure_ascii=False, indent=1, sort_keys=True) + "\n",
                   encoding="utf-8")


if __name__ == "__main__":
    main(sys.argv[1], sys.argv[2])
