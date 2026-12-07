from app.schemas import Run


class StubError(Exception):
    def __init__(self, suite: str):
        super().__init__(f"{suite} execution is not implemented")
        self.suite = suite


async def run(item: Run) -> None:
    raise StubError(item.suite)
