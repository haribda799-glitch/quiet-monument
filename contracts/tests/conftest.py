from pathlib import Path

import boa
import pytest

CONTRACT_PATH = Path(__file__).resolve().parents[1] / "src" / "FamilyRelicRegistry.vy"

ONE_ETHER = 10**18


@pytest.fixture(autouse=True)
def isolated_env():
    """Roll back all chain state (balances, time, storage) after each test."""
    with boa.env.anchor():
        yield


@pytest.fixture
def admin():
    addr = boa.env.generate_address("admin")
    boa.env.set_balance(addr, 100 * ONE_ETHER)
    return addr


@pytest.fixture
def treasury():
    return boa.env.generate_address("treasury")


@pytest.fixture
def keeper():
    addr = boa.env.generate_address("keeper")
    boa.env.set_balance(addr, 100 * ONE_ETHER)
    return addr


@pytest.fixture
def guardian():
    addr = boa.env.generate_address("guardian")
    boa.env.set_balance(addr, 100 * ONE_ETHER)
    return addr


@pytest.fixture
def stranger():
    addr = boa.env.generate_address("stranger")
    boa.env.set_balance(addr, 100 * ONE_ETHER)
    return addr


@pytest.fixture
def deploy(admin, treasury):
    def _deploy(mint_fee: int = 0, treasury_addr=None):
        with boa.env.prank(admin):
            return boa.load(
                str(CONTRACT_PATH),
                treasury if treasury_addr is None else treasury_addr,
                mint_fee,
            )

    return _deploy


@pytest.fixture
def registry(deploy):
    return deploy(0)
