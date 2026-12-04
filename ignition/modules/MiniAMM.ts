import { buildModule } from "@nomicfoundation/hardhat-ignition/modules";

const INITIAL_SUPPLY = 1_000_000n * 10n ** 18n;

export default buildModule("MiniAMMModule", (m) => {
  const initialSupply = m.getParameter("initialSupply", INITIAL_SUPPLY);

  const tokenA = m.contract(
    "TestERC20",
    ["MiniUSD", "mUSD", initialSupply],
    { id: "TokenA" },
  );
  const tokenB = m.contract(
    "TestERC20",
    ["MiniETH", "mETH", initialSupply],
    { id: "TokenB" },
  );

  const miniAMM = m.contract("MiniAMM", [tokenA, tokenB]);

  return { tokenA, tokenB, miniAMM };
});
