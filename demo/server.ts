import http from "node:http";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import {
  createPublicClient,
  createWalletClient,
  encodeFunctionData,
  formatEther,
  getAddress,
  getContract,
  http as viemHttp,
  isAddress,
  parseEther,
} from "viem";
import { privateKeyToAccount } from "viem/accounts";
import { hardhat } from "viem/chains";

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const RPC_URL = process.env.RPC_URL ?? "http://127.0.0.1:8545";
const PORT = Number(process.env.PORT ?? 3000);
const DEAD_ADDRESS = getAddress("0x000000000000000000000000000000000000dEaD");

// Standard Hardhat Account #0 & #1 addresses
const OWNER_KEY =
  "0xac0974bec39a17e36ba4a6b4d238ff944bacb478cbed5efcae784d7bf4f2ff80" as const;
const TRADER_ADDRESS = getAddress("0x70997970C51812dc3A010C7d01b50e0d17dc79C8");

function loadArtifact(relPath: string) {
  const fullPath = path.resolve(__dirname, "..", "artifacts", "contracts", relPath);
  return JSON.parse(fs.readFileSync(fullPath, "utf-8"));
}

const erc20Artifact = loadArtifact("TestERC20.sol/TestERC20.json");
const ammArtifact = loadArtifact("MiniAMM.sol/MiniAMM.json");

interface LogEntry {
  id: number;
  time: string;
  type: "deploy" | "liquidity" | "swap" | "error" | "info";
  title: string;
  details: string;
}

const ownerAccount = privateKeyToAccount(OWNER_KEY);
const publicClient = createPublicClient({
  chain: hardhat,
  transport: viemHttp(RPC_URL),
});
const ownerWallet = createWalletClient({
  account: ownerAccount,
  chain: hardhat,
  transport: viemHttp(RPC_URL),
});

let state: {
  tokenA: any;
  tokenB: any;
  amm: any;
  logs: LogEntry[];
  logSeq: number;
};

function addLog(type: LogEntry["type"], title: string, details: string) {
  const entry: LogEntry = {
    id: ++state.logSeq,
    time: new Date().toLocaleTimeString(),
    type,
    title,
    details,
  };
  state.logs.unshift(entry);
  if (state.logs.length > 100) state.logs.pop();
  return entry;
}

async function deployContract(artifact: any, args: unknown[]) {
  const hash = await ownerWallet.deployContract({
    abi: artifact.abi,
    bytecode: artifact.bytecode,
    args,
  });
  const receipt = await publicClient.waitForTransactionReceipt({ hash });
  if (!receipt.contractAddress) {
    throw new Error("Contract deployment failed: missing contractAddress");
  }
  return getContract({
    address: receipt.contractAddress,
    abi: artifact.abi,
    client: { public: publicClient, wallet: ownerWallet },
  });
}

async function deployAll(seedPool = true) {
  const initialSupply = parseEther("1000000");

  const tokenA = await deployContract(erc20Artifact, ["Token A", "TKA", initialSupply]);
  const tokenB = await deployContract(erc20Artifact, ["Token B", "TKB", initialSupply]);
  const amm = await deployContract(ammArtifact, [tokenA.address, tokenB.address]);

  // Fund Hardhat Account #1 with 100,000 TKA & 100,000 TKB
  const fundAmount = parseEther("100000");
  const tx1 = await tokenA.write.transfer([TRADER_ADDRESS, fundAmount]);
  await publicClient.waitForTransactionReceipt({ hash: tx1 });
  const tx2 = await tokenB.write.transfer([TRADER_ADDRESS, fundAmount]);
  await publicClient.waitForTransactionReceipt({ hash: tx2 });

  state = {
    tokenA,
    tokenB,
    amm,
    logs: [],
    logSeq: 0,
  };

  addLog(
    "deploy",
    "Contracts Deployed to Local Hardhat Node",
    `TokenA (TKA): ${tokenA.address} | TokenB (TKB): ${tokenB.address} | MiniAMM: ${amm.address}`
  );
  addLog(
    "info",
    "Accounts Funded",
    `Owner (#0): ${ownerAccount.address} | Trader (#1): ${TRADER_ADDRESS} (100,000 TKA & 100,000 TKB)`
  );

  if (seedPool) {
    const seedAmount = parseEther("10000");
    const ap1 = await tokenA.write.approve([amm.address, seedAmount]);
    await publicClient.waitForTransactionReceipt({ hash: ap1 });
    const ap2 = await tokenB.write.approve([amm.address, seedAmount]);
    await publicClient.waitForTransactionReceipt({ hash: ap2 });

    const seedTx = await amm.write.addLiquidity([seedAmount, seedAmount, 0n]);
    await publicClient.waitForTransactionReceipt({ hash: seedTx });
    addLog(
      "liquidity",
      "Initial Liquidity Seeded",
      `Account #0 added 10,000 TKA + 10,000 TKB (1000 wei locked at 0x...dEaD) | tx: ${seedTx}`
    );
  }
}

async function getSnapshot(rawAddress?: string | null) {
  const hasValidAddress = rawAddress && isAddress(rawAddress);
  const addr = hasValidAddress ? getAddress(rawAddress) : null;

  const [deadLP, totalSupply, reserveA, reserveB] = await Promise.all([
    state.amm.read.balanceOf([DEAD_ADDRESS]) as Promise<bigint>,
    state.amm.read.totalSupply() as Promise<bigint>,
    state.amm.read.reserveA() as Promise<bigint>,
    state.amm.read.reserveB() as Promise<bigint>,
  ]);

  let balA = 0n;
  let balB = 0n;
  let balLP = 0n;
  let allowA = 0n;
  let allowB = 0n;

  if (addr) {
    [balA, balB, balLP, allowA, allowB] = await Promise.all([
      state.tokenA.read.balanceOf([addr]) as Promise<bigint>,
      state.tokenB.read.balanceOf([addr]) as Promise<bigint>,
      state.amm.read.balanceOf([addr]) as Promise<bigint>,
      state.tokenA.read.allowance([addr, state.amm.address]) as Promise<bigint>,
      state.tokenB.read.allowance([addr, state.amm.address]) as Promise<bigint>,
    ]);
  }

  const lpPercent =
    totalSupply > 0n
      ? ((Number(balLP) / Number(totalSupply)) * 100).toFixed(2)
      : "0.00";

  const resANum = Number(formatEther(reserveA));
  const resBNum = Number(formatEther(reserveB));
  const k = resANum * resBNum;

  return {
    connectedAddress: addr,
    rpcUrl: RPC_URL,
    contracts: {
      tokenA: state.tokenA.address,
      tokenB: state.tokenB.address,
      amm: state.amm.address,
    },
    balances: {
      tokenA: formatEther(balA),
      tokenB: formatEther(balB),
      lpShares: formatEther(balLP),
      lpPercent,
    },
    allowances: {
      tokenA: formatEther(allowA),
      tokenB: formatEther(allowB),
    },
    pool: {
      reserveA: formatEther(reserveA),
      reserveB: formatEther(reserveB),
      totalSupply: formatEther(totalSupply),
      deadLockedWei: deadLP.toString(),
      k: k.toLocaleString("en-US", { maximumFractionDigits: 2 }),
      priceAinB: resANum > 0 ? (resBNum / resANum).toFixed(6) : "0",
    },
    logs: state.logs,
  };
}

function readJsonBody(req: http.IncomingMessage): Promise<any> {
  return new Promise((resolve, reject) => {
    let data = "";
    req.on("data", (chunk) => {
      data += chunk;
    });
    req.on("end", () => {
      try {
        resolve(data ? JSON.parse(data) : {});
      } catch (err) {
        reject(err);
      }
    });
    req.on("error", reject);
  });
}

function sendJson(res: http.ServerResponse, status: number, payload: unknown) {
  res.writeHead(status, { "Content-Type": "application/json; charset=utf-8" });
  res.end(JSON.stringify(payload));
}

const server = http.createServer(async (req, res) => {
  const url = new URL(req.url ?? "/", `http://localhost:${PORT}`);

  try {
    if (req.method === "GET" && url.pathname === "/") {
      const html = fs.readFileSync(path.join(__dirname, "index.html"), "utf-8");
      res.writeHead(200, { "Content-Type": "text/html; charset=utf-8" });
      res.end(html);
      return;
    }

    if (req.method === "GET" && url.pathname === "/api/state") {
      const address = url.searchParams.get("address");
      sendJson(res, 200, await getSnapshot(address));
      return;
    }

    if (req.method === "GET" && url.pathname === "/api/quote") {
      const direction = url.searchParams.get("direction") === "BtoA" ? "BtoA" : "AtoB";
      const amountStr = url.searchParams.get("amount") ?? "0";
      const amountIn = parseEther(amountStr || "0");
      if (amountIn <= 0n) {
        sendJson(res, 200, { amountOut: "0" });
        return;
      }

      const [reserveA, reserveB] = await Promise.all([
        state.amm.read.reserveA() as Promise<bigint>,
        state.amm.read.reserveB() as Promise<bigint>,
      ]);

      if (reserveA === 0n || reserveB === 0n) {
        sendJson(res, 200, { amountOut: "0", emptyPool: true });
        return;
      }

      const [resIn, resOut] =
        direction === "AtoB" ? [reserveA, reserveB] : [reserveB, reserveA];
      const out = (await state.amm.read.getAmountOut([
        amountIn,
        resIn,
        resOut,
      ])) as bigint;
      sendJson(res, 200, { amountOut: formatEther(out), emptyPool: false });
      return;
    }

    if (req.method === "POST" && url.pathname === "/api/tx/approve") {
      const body = await readJsonBody(req);
      const token = body.token === "B" ? state.tokenB : state.tokenA;
      const amount = parseEther(String(body.amount ?? "1000000"));
      const data = encodeFunctionData({
        abi: erc20Artifact.abi,
        functionName: "approve",
        args: [state.amm.address, amount],
      });
      sendJson(res, 200, { to: token.address, data });
      return;
    }

    if (req.method === "POST" && url.pathname === "/api/tx/swap") {
      const body = await readJsonBody(req);
      const direction = body.direction === "BtoA" ? "BtoA" : "AtoB";
      const tokenIn = direction === "AtoB" ? state.tokenA.address : state.tokenB.address;
      const amountIn = parseEther(String(body.amountIn ?? "0"));
      const minOut = parseEther(String(body.minAmountOut ?? "0"));
      const to = getAddress(body.to);

      const data = encodeFunctionData({
        abi: ammArtifact.abi,
        functionName: "swap",
        args: [tokenIn, amountIn, minOut, to],
      });
      sendJson(res, 200, { to: state.amm.address, data });
      return;
    }

    if (req.method === "POST" && url.pathname === "/api/tx/add-liquidity") {
      const body = await readJsonBody(req);
      const amountA = parseEther(String(body.amountA ?? "0"));
      const amountB = parseEther(String(body.amountB ?? "0"));
      const minShares = parseEther(String(body.minShares ?? "0"));

      const data = encodeFunctionData({
        abi: ammArtifact.abi,
        functionName: "addLiquidity",
        args: [amountA, amountB, minShares],
      });
      sendJson(res, 200, { to: state.amm.address, data });
      return;
    }

    if (req.method === "POST" && url.pathname === "/api/tx/remove-liquidity") {
      const body = await readJsonBody(req);
      const shares = parseEther(String(body.shares ?? "0"));
      const minA = parseEther(String(body.minAmountA ?? "0"));
      const minB = parseEther(String(body.minAmountB ?? "0"));

      const data = encodeFunctionData({
        abi: ammArtifact.abi,
        functionName: "removeLiquidity",
        args: [shares, minA, minB],
      });
      sendJson(res, 200, { to: state.amm.address, data });
      return;
    }

    if (req.method === "POST" && url.pathname === "/api/faucet") {
      const body = await readJsonBody(req);
      const to = getAddress(body.address);
      const amount = parseEther("10000");
      const h1 = await state.tokenA.write.transfer([to, amount]);
      await publicClient.waitForTransactionReceipt({ hash: h1 });
      const h2 = await state.tokenB.write.transfer([to, amount]);
      await publicClient.waitForTransactionReceipt({ hash: h2 });
      addLog("info", "Faucet Sent", `Sent 10,000 TKA + 10,000 TKB to ${to}`);
      sendJson(res, 200, await getSnapshot(to));
      return;
    }

    if (req.method === "POST" && url.pathname === "/api/log") {
      const body = await readJsonBody(req);
      addLog(body.type ?? "info", body.title ?? "Event", body.details ?? "");
      sendJson(res, 200, { logs: state.logs });
      return;
    }

    if (req.method === "POST" && url.pathname === "/api/reset") {
      const body = await readJsonBody(req);
      const seed = body.seed !== false;
      await deployAll(seed);
      sendJson(res, 200, await getSnapshot(body.address ?? null));
      return;
    }

    sendJson(res, 404, { error: "Not found" });
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    sendJson(res, 400, { error: msg.split("\n")[0] });
  }
});

deployAll(true)
  .then(() => {
    server.listen(PORT, () => {
      console.log(`\nConnected to Hardhat RPC: ${RPC_URL}`);
      console.log(`MiniAMM MetaMask Demo running at http://localhost:${PORT}\n`);
    });
  })
  .catch((err) => {
    console.error(`\nFailed to connect or deploy to ${RPC_URL}.`);
    console.error(`Make sure your local Hardhat node is running: npx hardhat node\n`);
    console.error(err instanceof Error ? err.message : err);
    process.exit(1);
  });
