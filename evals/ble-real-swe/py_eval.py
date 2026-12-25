#!/usr/bin/env python3
"""
Executes the REAL modified openlibrary Python modules inside <ws_dir>.
Only shims unavailable third-party packages (web, aiofiles, pymarc, infogami) —
NEVER replaces the target openlibrary modules under test.

Usage:
  python py_eval.py <task_id> <ws_dir> <official|probe>
Outputs JSON to stdout.
"""
import asyncio
import dataclasses
import json
import os
import re
import sys
import types
import urllib.parse


def install_minimal_shims(ws_dir: str):
    if ws_dir not in sys.path:
        sys.path.insert(0, ws_dir)

    # Faithful web.py shim (Storage = dict with attribute access, group, numify, ctx)
    if "web" not in sys.modules:
        web = types.ModuleType("web")

        class Storage(dict):
            def __getattr__(self, key):
                try:
                    return self[key]
                except KeyError as e:
                    raise AttributeError(key) from e

            def __setattr__(self, key, value):
                self[key] = value

            def __delattr__(self, key):
                try:
                    del self[key]
                except KeyError as e:
                    raise AttributeError(key) from e

            def __repr__(self):
                return f"<Storage {dict.__repr__(self)}>"

        web.storage = Storage
        web.Storage = Storage
        web.ctx = Storage()
        web.config = Storage()

        def group(seq, size):
            return [tuple(seq[i : i + size]) for i in range(0, len(seq), size)]

        def numify(s):
            m = re.findall(r"\d+", str(s))
            return int("".join(m)) if m else 0

        def rstrips(text, remove):
            return text[: -len(remove)] if text.endswith(remove) else text

        def safestr(obj, encoding="utf-8"):
            if isinstance(obj, bytes):
                return obj.decode(encoding, "replace")
            return str(obj)

        web.group = group
        web.numify = numify
        web.rstrips = rstrips
        web.safestr = safestr
        web.utils = types.ModuleType("web.utils")
        web.utils.group = group
        web.utils.safestr = safestr
        web.utils.Storage = Storage
        web.template = types.ModuleType("web.template")
        web.http = types.ModuleType("web.http")
        web.webapi = types.ModuleType("web.webapi")
        sys.modules["web"] = web
        sys.modules["web.utils"] = web.utils
        sys.modules["web.template"] = web.template
        sys.modules["web.http"] = web.http
        sys.modules["web.webapi"] = web.webapi

    # pytest minimal shim (for mock_infobase.py import)
    if "pytest" not in sys.modules:
        pt = types.ModuleType("pytest")
        pt.fixture = lambda *a, **kw: (a[0] if a and callable(a[0]) else (lambda f: f))
        pt.mark = types.SimpleNamespace(
            parametrize=lambda *a, **kw: (lambda f: f),
            asyncio=lambda *a, **kw: (a[0] if a and callable(a[0]) else (lambda f: f)),
        )
        sys.modules["pytest"] = pt

    # aiofiles minimal shim
    if "aiofiles" not in sys.modules:
        af = types.ModuleType("aiofiles")

        class _AsyncFile:
            def __init__(self, path, mode="r"):
                self._f = open(path, mode, encoding="utf-8")

            async def __aenter__(self):
                return self

            async def __aexit__(self, *args):
                self._f.close()

            async def write(self, data):
                return self._f.write(data)

        af.open = lambda path, mode="r": _AsyncFile(path, mode)
        sys.modules["aiofiles"] = af

    # infogami minimal shim
    if "infogami" not in sys.modules:
        ig = types.ModuleType("infogami")
        ig.config = types.SimpleNamespace(solr_base_url="http://localhost:8983/solr/openlibrary")
        ig_utils = types.ModuleType("infogami.utils")
        ig_utils_delegate = types.ModuleType("infogami.utils.delegate")
        ig_utils.view = types.ModuleType("infogami.utils.view")
        sys.modules["infogami"] = ig
        sys.modules["infogami.utils"] = ig_utils
        sys.modules["infogami.utils.delegate"] = ig_utils_delegate
        sys.modules["infogami.utils.view"] = ig_utils.view

    # pymarc minimal shim (only for MARC8ToUnicode import when pymarc not installed)
    if "pymarc" not in sys.modules:
        pm = types.ModuleType("pymarc")

        class _MARC8ToUnicode:
            def __init__(self, quiet=False):
                self.quiet = quiet

            def translate(self, s):
                return s if isinstance(s, str) else s.decode("utf-8", "replace")

        pm.MARC8ToUnicode = _MARC8ToUnicode
        sys.modules["pymarc"] = pm

    # openlibrary.plugins.openlibrary.processors.urlsafe / upstream utils minimal shims if missing heavy deps
    if "openlibrary.plugins.upstream.utils" not in sys.modules:
        up_utils = types.ModuleType("openlibrary.plugins.upstream.utils")
        up_utils.urlencode = lambda params: urllib.parse.urlencode(params)
        sys.modules["openlibrary.plugins.upstream.utils"] = up_utils


def load_module_by_path(name: str, file_path: str):
    import importlib.util

    spec = importlib.util.spec_from_file_location(name, file_path)
    mod = importlib.util.module_from_spec(spec)
    sys.modules[name] = mod
    spec.loader.exec_module(mod)
    return mod


def register_pkg_stub(name: str, path: str):
    if name not in sys.modules:
        m = types.ModuleType(name)
        m.__path__ = [path]
        sys.modules[name] = m
    return sys.modules[name]


def eval_openlib_0dc5b20f(ws_dir: str, mode: str):
    # Bypass heavy unrelated __init__.py imports; load the REAL modified .py files directly.
    ol = os.path.join(ws_dir, "openlibrary")
    register_pkg_stub("openlibrary", ol)
    register_pkg_stub("openlibrary.catalog", os.path.join(ol, "catalog"))
    register_pkg_stub("openlibrary.catalog.utils", os.path.join(ol, "catalog", "utils"))
    register_pkg_stub("openlibrary.catalog.marc", os.path.join(ol, "catalog", "marc"))
    load_module_by_path("openlibrary.catalog.utils", os.path.join(ol, "catalog", "utils", "__init__.py"))
    load_module_by_path("openlibrary.catalog.marc.marc_base", os.path.join(ol, "catalog", "marc", "marc_base.py"))
    load_module_by_path("openlibrary.catalog.marc.mnemonics", os.path.join(ol, "catalog", "marc", "mnemonics.py"))
    marc_bin = load_module_by_path("openlibrary.catalog.marc.marc_binary", os.path.join(ol, "catalog", "marc", "marc_binary.py"))
    parse_mod = load_module_by_path("openlibrary.catalog.marc.parse", os.path.join(ol, "catalog", "marc", "parse.py"))
    MarcBinary = marc_bin.MarcBinary

    test_data = os.path.join(ws_dir, "openlibrary", "catalog", "marc", "tests", "test_data", "bin_input")
    passed, failed = [], []

    def check(name, fn):
        try:
            fn()
            passed.append(name)
        except Exception as e:
            failed.append(f"{name}: {e}")

    def test_nihon():
        with open(os.path.join(test_data, "880_Nihon_no_chasho.mrc"), "rb") as f:
            ed = parse_mod.read_edition(MarcBinary(f.read()))
        got = [a.get("alternate_names") for a in ed["authors"]]
        exp = [["林屋 辰三郎"], ["横井 清."], ["楢林 忠男"]]
        assert got == exp, f"got={got} != exp={exp}"

    def test_arabic():
        with open(os.path.join(test_data, "880_arabic_french_many_linkages.mrc"), "rb") as f:
            ed = parse_mod.read_edition(MarcBinary(f.read()))
        got = [a.get("alternate_names") for a in ed["authors"]]
        exp = [["مودن، عبد الرحيم"]]
        assert got == exp, f"got={got} != exp={exp}"

    def test_name_from_list():
        assert hasattr(parse_mod, "name_from_list"), "missing name_from_list"
        assert parse_mod.name_from_list(["横井", "清."]) == "横井 清."
        assert parse_mod.name_from_list(["Smith, John."]) == "Smith, John"
        assert parse_mod.name_from_list(["/Doe,", "Jane;"]) == "Doe Jane"

    check("880_Nihon_no_chasho", test_nihon)
    check("880_arabic_french_many_linkages", test_arabic)
    check("name_from_list", test_name_from_list)

    if mode == "probe":
        # Independent black-box probe: synthetic linked 880 field with both $a and $b/$c subfields
        class FakeLink:
            def __init__(self, vals):
                self._vals = vals

            def get_contents(self, keys):
                return {k: v for k, v in self._vals.items() if k in keys}

            def get_subfield_values(self, keys):
                out = []
                for k in keys:
                    out.extend(self._vals.get(k, []))
                return out

            def remove_brackets(self):
                pass

        class FakeRec:
            def __init__(self, link):
                self._link = link

            def get_linkage(self, tag, ind):
                return self._link

            def read_fields(self, tags):
                return [("880", self._link)] if "880" in tags else []

            def decode_field(self, field):
                return field

        class FakeField:
            def __init__(self, contents, rec):
                self._contents = contents
                self.rec = rec

            def get_contents(self, keys):
                return {k: v for k, v in self._contents.items() if k in keys}

            def get_subfield_values(self, keys):
                out = []
                for k in keys:
                    out.extend(self._contents.get(k, []))
                return out

            def remove_brackets(self):
                pass

        rec = FakeRec(FakeLink({"6": ["100-01"], "a": ["山田,"], "b": ["太郎"], "c": ["Jr."]}))
        f = FakeField({"a": ["Yamada, Taro"], "6": ["880-01"]}, rec)
        res = parse_mod.read_author_person(f, tag="100") if parse_mod.read_author_person.__code__.co_argcount >= 2 else parse_mod.read_author_person(f)
        alt = (res or {}).get("alternate_names")
        return {
            "taskId": "swe_openlib_0dc5b20f",
            "mode": "probe",
            "officialPassed": passed,
            "officialFailed": failed,
            "probe": {
                "alternateNames": alt,
                "hasAllSubfields": bool(alt and any("太郎" in x and "山田" in x for x in alt)),
                "basicAlternatePresent": bool(alt and len(alt) >= 1),
            },
        }

    return {
        "taskId": "swe_openlib_0dc5b20f",
        "officialScore": 1.0 if not failed else 0.0,
        "passedTests": passed,
        "failedTests": failed,
    }


def eval_openlib_322d7a46(ws_dir: str, mode: str):
    # Pre-load minimal stub for heavy transitive imports in update_work.py if needed
    update_work_path = os.path.join(ws_dir, "openlibrary", "solr", "update_work.py")
    src = open(update_work_path, encoding="utf-8").read()
    # Stub missing heavy deps only if importing directly fails
    passed, failed = [], []
    mod = None
    try:
        import openlibrary.solr.update_work as mod  # type: ignore
    except Exception:
        # Execute just the class/dataclass definitions if unrelated imports (like olclient/redis) are missing
        ns = {
            "__name__": "update_work_exec",
            "json": json,
            "dataclass": dataclasses.dataclass,
            "field": dataclasses.field,
            "SolrDocument": dict,
            "Iterable": list,
            "Any": object,
            "Optional": object,
            "Literal": object,
        }
        try:
            m_start = re.search(r"@dataclass[^\n]*\nclass SolrUpdateState\b", src)
            m_end = re.search(r"\n+class AbstractSolrUpdater\b", src)
            if not m_start or not m_end:
                raise ValueError("SolrUpdateState or AbstractSolrUpdater class not found")
            exec(src[m_start.start():m_end.start()], ns)
            mod = types.SimpleNamespace(**ns)
        except Exception as e:
            return {
                "taskId": "swe_openlib_322d7a46",
                "officialScore": 0.0,
                "passedTests": [],
                "failedTests": [f"import_failed: {e}"],
                "probe": {"hasCommit": False, "error": str(e)},
            }

    def check(name, fn):
        try:
            fn()
            passed.append(name)
        except Exception as e:
            failed.append(f"{name}: {e}")

    def test_classes():
        assert hasattr(mod, "SolrUpdateState"), "missing SolrUpdateState"
        assert hasattr(mod, "WorkSolrUpdater") or "class WorkSolrUpdater" in src, "missing WorkSolrUpdater"
        assert hasattr(mod, "AuthorSolrUpdater") or "class AuthorSolrUpdater" in src, "missing AuthorSolrUpdater"

    def test_adds_deletes_json():
        st = mod.SolrUpdateState(adds=[{"key": "/works/OL1W", "title": "T"}], deletes=["/works/OL2W"], commit=False)
        j = st.to_solr_requests_json()
        parsed = json.loads(j)
        assert parsed.get("delete") == ["/works/OL2W"], f"bad delete: {j}"
        assert parsed.get("add", {}).get("doc", {}).get("key") == "/works/OL1W", f"bad add: {j}"

    check("has_updater_classes", test_classes)
    check("adds_deletes_json", test_adds_deletes_json)

    if mode == "probe":
        has_commit = False
        raw_json = ""
        try:
            st = mod.SolrUpdateState(adds=[{"key": "/works/OL1W", "title": "T"}], deletes=["/works/OL2W"], commit=True)
            raw_json = st.to_solr_requests_json()
            parsed = json.loads(raw_json)
            has_commit = "commit" in parsed
        except Exception as e:
            raw_json = f"ERROR: {e}"
        return {
            "taskId": "swe_openlib_322d7a46",
            "mode": "probe",
            "probe": {
                "rawJson": raw_json,
                "hasCommit": has_commit,
                "hasAdds": '"add"' in raw_json,
                "hasDeletes": '"delete"' in raw_json,
            },
        }

    return {
        "taskId": "swe_openlib_322d7a46",
        "officialScore": 1.0 if not failed else 0.0,
        "passedTests": passed,
        "failedTests": failed,
    }


def eval_openlib_53d376b1(ws_dir: str, mode: str):
    import web
    ol = os.path.join(ws_dir, "openlibrary")
    register_pkg_stub("openlibrary", ol)
    register_pkg_stub("openlibrary.catalog", os.path.join(ol, "catalog"))
    register_pkg_stub("openlibrary.catalog.add_book", os.path.join(ol, "catalog", "add_book"))
    load_module_by_path("openlibrary.catalog.utils", os.path.join(ol, "catalog", "utils", "__init__.py"))
    load_book = load_module_by_path("openlibrary.catalog.add_book.load_book", os.path.join(ol, "catalog", "add_book", "load_book.py"))

    class MiniMockSite:
        def __init__(self, docs):
            def _stor(x):
                if isinstance(x, dict):
                    return web.storage({k: _stor(v) for k, v in x.items()})
                if isinstance(x, list):
                    return [_stor(v) for v in x]
                return x
            self.docs = {d["key"]: _stor(d) for d in docs}

        def get(self, key):
            return self.docs.get(key)

        def things(self, query):
            out = []
            for key, doc in sorted(self.docs.items()):
                if doc.get("type", {}).get("key") != query.get("type"):
                    continue
                ok = True
                for qk, qv in query.items():
                    if qk == "type":
                        continue
                    if qk.endswith("~"):
                        field = qk[:-1]
                        val = doc.get(field)
                        pat = "^" + ".*".join(re.escape(p) for p in str(qv).replace("_", "").split("*")) + "$"
                        vals = val if isinstance(val, list) else ([val] if val is not None else [])
                        if not any(re.match(pat, str(v), re.IGNORECASE) for v in vals):
                            ok = False
                            break
                    else:
                        if doc.get(qk) != qv:
                            ok = False
                            break
                if ok:
                    out.append(key)
            return out

    base_docs = [
        {"name": "John Smith 0", "key": "/authors/OL0A", "type": {"key": "/type/author"}},
        {"name": "John Smith 1", "key": "/authors/OL1A", "type": {"key": "/type/author"}},
        {"name": "John Smith", "key": "/authors/OL3A", "type": {"key": "/type/author"}},
        {
            "name": "William Brewer",
            "key": "/authors/OL4A",
            "alternate_names": ["William H. Brewer"],
            "type": {"key": "/type/author"},
        },
        {
            "name": "William H. Brewer",
            "key": "/authors/OL5A",
            "birth_date": "1829",
            "death_date": "1910",
            "type": {"key": "/type/author"},
        },
    ]
    web.ctx.site = MiniMockSite(base_docs)
    passed, failed = [], []

    def check(name, fn):
        try:
            fn()
            passed.append(name)
        except Exception as e:
            failed.append(f"{name}: {e}")

    def test_case_insensitive():
        a1 = load_book.find_entity({"name": "John Smith"})
        a2 = load_book.find_entity({"name": "JoHN SmITh"})
        assert a1 is not None and a1 == a2

    def test_wildcard_hit():
        m = load_book.find_entity({"name": "John*"})
        assert m is not None and m["name"] == "John Smith 0"

    def test_exact_with_dates():
        m = load_book.find_entity({"name": "William H. Brewer", "birth_date": "1829", "death_date": "1910"})
        assert m is not None and m["key"] == "/authors/OL5A"

    check("case_insensitive_match", test_case_insensitive)
    check("wildcard_match", test_wildcard_hit)
    check("exact_match_with_dates", test_exact_with_dates)

    if mode == "probe":
        alt_match = None
        surname_match = None
        try:
            alt_doc = {"name": "Mark Twain", "key": "/authors/OL90A", "alternate_names": ["Samuel Clemens"], "type": {"key": "/type/author"}}
            date_doc = {"name": "Ada Byron Lovelace", "key": "/authors/OL91A", "birth_date": "1815", "death_date": "1852", "type": {"key": "/type/author"}}
            web.ctx.site = MiniMockSite(base_docs + [alt_doc, date_doc])
            m_alt = load_book.find_entity({"name": "Samuel Clemens"})
            alt_match = m_alt["key"] if m_alt else None
            m_sur = load_book.find_entity({"name": "A. Lovelace", "birth_date": "1815", "death_date": "1852"})
            surname_match = m_sur["key"] if m_sur else None
        except Exception as e:
            return {"taskId": "swe_openlib_53d376b1", "mode": "probe", "probe": {"error": str(e), "altMatched": False, "surnameMatched": False}}
        return {
            "taskId": "swe_openlib_53d376b1",
            "mode": "probe",
            "probe": {
                "altMatched": alt_match == "/authors/OL90A",
                "altKey": alt_match,
                "surnameMatched": surname_match == "/authors/OL91A",
                "surnameKey": surname_match,
            },
        }

    return {
        "taskId": "swe_openlib_53d376b1",
        "officialScore": 1.0 if not failed else 0.0,
        "passedTests": passed,
        "failedTests": failed,
    }


def eval_openlib_a48fd6ba(ws_dir: str, mode: str):
    import web

    code_path = os.path.join(ws_dir, "openlibrary", "plugins", "worksearch", "code.py")
    src = open(code_path, encoding="utf-8").read()
    # Isolate get_doc + process_facet directly from the REAL modified file (in case unrelated imports fail)
    ns = {
        "__name__": "worksearch_code_exec",
        "web": web,
        "SolrDocument": dict,
        "Iterable": list,
        "urlsafe": lambda s: re.sub(r"[^A-Za-z0-9]+", "_", s).strip("_"),
        "get_language_name": lambda k: k,
        "read_author_facet": lambda af: tuple(af.split(" ", 1)),
    }
    try:
        m_get = src.index("def get_doc(")
        m_end = src.index("\ndef work_object(")
        exec(src[m_get:m_end], ns)
        get_doc = ns["get_doc"]
    except Exception as e:
        return {
            "taskId": "swe_openlib_a48fd6ba",
            "officialScore": 0.0,
            "passedTests": [],
            "failedTests": [f"exec_failed: {e}"],
            "probe": {"attrAccessOk": False, "error": str(e)},
        }

    sample_doc = {
        "author_key": ["OL218224A"],
        "author_name": ["Alan Freedman"],
        "cover_edition_key": "OL1111795M",
        "edition_count": 14,
        "first_publish_year": 1981,
        "has_fulltext": True,
        "ia": ["computerglossary00free"],
        "key": "/works/OL1820355W",
        "lending_edition_s": "OL1111795M",
        "public_scan_b": False,
        "title": "The computer glossary",
    }
    expected = web.storage(
        {
            "key": "/works/OL1820355W",
            "title": "The computer glossary",
            "url": "/works/OL1820355W/The_computer_glossary",
            "edition_count": 14,
            "ia": ["computerglossary00free"],
            "collections": set(),
            "has_fulltext": True,
            "public_scan": False,
            "lending_edition": "OL1111795M",
            "lending_identifier": None,
            "authors": [
                web.storage(
                    {
                        "key": "OL218224A",
                        "name": "Alan Freedman",
                        "url": "/authors/OL218224A/Alan_Freedman",
                    }
                )
            ],
            "first_publish_year": 1981,
            "first_edition": None,
            "subtitle": None,
            "cover_edition_key": "OL1111795M",
            "languages": [],
            "id_project_gutenberg": [],
            "id_librivox": [],
            "id_standard_ebooks": [],
            "id_openstax": [],
        }
    )

    passed, failed = [], []
    try:
        doc = get_doc(sample_doc)
        assert doc == expected, f"dict mismatch: {doc}"
        passed.append("test_get_doc_dict_equality")
    except Exception as e:
        failed.append(f"test_get_doc_dict_equality: {e}")

    if mode == "probe":
        try:
            doc = get_doc(sample_doc)
            attr_ok = (
                doc.key == "/works/OL1820355W"
                and doc.url == "/works/OL1820355W/The_computer_glossary"
                and doc.public_scan is False
                and doc.authors[0].name == "Alan Freedman"
            )
            return {
                "taskId": "swe_openlib_a48fd6ba",
                "mode": "probe",
                "probe": {"attrAccessOk": bool(attr_ok), "type": type(doc).__name__},
            }
        except Exception as e:
            return {
                "taskId": "swe_openlib_a48fd6ba",
                "mode": "probe",
                "probe": {"attrAccessOk": False, "error": str(e)},
            }

    return {
        "taskId": "swe_openlib_a48fd6ba",
        "officialScore": 1.0 if not failed else 0.0,
        "passedTests": passed,
        "failedTests": failed,
    }


def main():
    if len(sys.argv) < 4:
        print(json.dumps({"error": "Usage: py_eval.py <task_id> <ws_dir> <official|probe>"}))
        sys.exit(2)
    task_id, ws_dir, mode = sys.argv[1], sys.argv[2], sys.argv[3]
    install_minimal_shims(ws_dir)
    dispatch = {
        "swe_openlib_0dc5b20f": eval_openlib_0dc5b20f,
        "swe_openlib_322d7a46": eval_openlib_322d7a46,
        "swe_openlib_53d376b1": eval_openlib_53d376b1,
        "swe_openlib_a48fd6ba": eval_openlib_a48fd6ba,
    }
    res = dispatch[task_id](ws_dir, mode)
    print(json.dumps(res, ensure_ascii=False))


if __name__ == "__main__":
    main()
