"""Exercise real progress exports against isolated company fixtures."""
import asyncio
import json
import unittest

from sqlalchemy import insert

from app.models.pm import PMProyecto
from tests import test_pm_physical_progress as flows


class ProjectExportTests(unittest.TestCase):
    setUp = flows.ProjectFlow.setUp
    tearDown = flows.ProjectFlow.tearDown
    request = flows.ProjectFlow.request
    post = flows.ProjectFlow.post

    def test_progress_download_is_independent_of_list_page(self):
        tenant = self.company.id
        self.db.execute(insert(PMProyecto), [
            dict(empresa_id=tenant, nombre=f"Proyecto {n:04}", estatus="activo")
            for n in range(1001)
        ])
        foreign = PMProyecto(empresa_id=self.other.id, nombre="Otra empresa", estatus="activo")
        hidden = PMProyecto(empresa_id=tenant, nombre="Inactivo", estatus="activo", activo=False)
        self.db.add_all([foreign, hidden])
        self.db.commit()

        async def read(path, query=b""):
            sent = []

            async def receive():
                return {"type": "http.request", "body": b"", "more_body": False}

            async def send(msg):
                sent.append(msg)

            scope = dict(type="http", asgi={"version": "3.0"}, http_version="1.1",
                         method="GET", scheme="http", path=path, raw_path=path.encode(),
                         query_string=query, client=("127.0.0.1", 1), server=("local-test", 80),
                         headers=[(b"authorization", ("Bearer " + self.token).encode())])
            await self.app(scope, receive, send)
            return sent[0]["status"], dict(sent[0]["headers"]), b"".join(m.get("body", b"") for m in sent)

        status, _, body = asyncio.run(read("/pm/simple/work-progress", b"offset=999&limit=2"))
        self.assertEqual(status, 200)
        result = json.loads(body)
        self.assertEqual(result["total"], 1001)
        keys = [item["proyecto_id"] for item in result["items"]]
        self.assertEqual(len(set(keys)), 2)
        for key in keys + [foreign.id, hidden.id]:
            with self.subTest(project=key):
                status, headers, document = asyncio.run(read(f"/pm/simple/projects/{key}/progress-report/pdf"))
                if key in keys:
                    self.assertEqual(status, 200)
                    self.assertEqual(headers[b"content-type"], b"application/pdf")
                    self.assertTrue(document.startswith(b"%PDF-"))
                else:
                    self.assertEqual(status, 404)
