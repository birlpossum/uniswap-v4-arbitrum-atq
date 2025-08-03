import fetch from "node-fetch";
import { ContractTag, ITagService } from "atq-types";
// --- constants & types ---
export const PAGE = 1000; // The Graph caps page size at 1 000
/**
 * Uniswap-V4 subgraph on Arbitrum
 * Subgraph ID: G5TsTKNi8yhPSV7kycaE23oWbqv9zzNqR49FoEQjzq1r
 */
export function endpoint(apiKey?: string): string {
  if (!apiKey || apiKey === "dummy") {
    return "https://gateway.thegraph.com/api/[api-key]/subgraphs/id/G5TsTKNi8yhPSV7kycaE23oWbqv9zzNqR49FoEQjzq1r";
  }
  return `https://gateway.thegraph.com/api/${apiKey}/subgraphs/id/G5TsTKNi8yhPSV7kycaE23oWbqv9zzNqR49FoEQjzq1r`;
}

// --- types ---
interface Token {
  id: string;
  name: string;
  symbol: string;
}

interface Pool {
  id: string;
  createdAtTimestamp: number;
  token0: Token;
  token1: Token;
  feeTier: string;
}

interface GraphQLData {
  pools: Pool[];
}

interface GraphQLResponse {
  data?: GraphQLData;
  errors?: { message: string }[];
}

// --- query ---
const PAIR_QUERY = `
  query GetPools($lastTimestamp: Int) {
    pools(
      first: 1000,
      orderBy: createdAtTimestamp,
      orderDirection: asc,
      where: { createdAtTimestamp_gt: $lastTimestamp }
    ) {
      id
      createdAtTimestamp
      feeTier
      token0 {
        id
        name
        symbol
      }
      token1 {
        id
        name
        symbol
      }
    }
  }
`;

const headers: Record<string, string> = {
  "Content-Type": "application/json",
  Accept: "application/json",
};

function containsHtmlOrMarkdown(text: string): boolean {
  return /<[^>]+>/.test(text);
}

function isError(e: unknown): e is Error {
  return (
    typeof e === "object" &&
    e !== null &&
    "message" in e &&
    typeof (e as Error).message === "string"
  );
}

function truncateString(text: string, maxLength: number) {
  if (text.length > maxLength) {
    return text.substring(0, maxLength - 3) + "...";
  }
  return text;
}

// --- utils ---
/** Decode 32-byte hex (with/without 0x) → printable ASCII, strip junk */
export function cleanSymbol(raw: string): string {
  const hex = raw.startsWith("0x") ? raw.slice(2) : raw;
  if (/^[0-9a-fA-F]{64}$/.test(hex)) {
    raw = Buffer.from(hex, "hex")
      .toString("utf8")
      .replace(/\u0000/g, "");
  }
  const txt = raw.replace(/[^\u0002-\u007f]/g, "").trim(); // printable ASCII
  return txt.length >= 2 && txt.length <= 32 ? txt : "";
}
/**
 * Transform pools into ContractTag objects, applying policy and field validation.
 */
function transformPoolsToTags(chainId: string, pools: Pool[]): ContractTag[] {
  // First, filter and log invalid entries
  const validPools: Pool[] = [];
  const rejectedNames: string[] = [];

  pools.forEach((pool) => {
    const token0Name = cleanSymbol(pool.token0.name);
    const token0Symbol = cleanSymbol(pool.token0.symbol);
    const token1Name = cleanSymbol(pool.token1.name);
    const token1Symbol = cleanSymbol(pool.token1.symbol);
    const token0Invalid =
      containsHtmlOrMarkdown(token0Name) ||
      containsHtmlOrMarkdown(token0Symbol);
    const token1Invalid =
      containsHtmlOrMarkdown(token1Name) ||
      containsHtmlOrMarkdown(token1Symbol);

    if (token0Invalid || token1Invalid) {
      if (token0Invalid) {
        rejectedNames.push(
          token0Name + ", Symbol: " + token0Symbol
        );
      }
      if (token1Invalid) {
        rejectedNames.push(
          token1Name + ", Symbol: " + token1Symbol
        );
      }
    } else {
      validPools.push(pool);
    }
  });

  // Log all rejected names
  if (rejectedNames.length > 0) {
    console.log(
      "Rejected token names due to HTML/Markdown content:",
      rejectedNames
    );
  }

  // Process valid pair into tags
  return validPools.map((pool) => {
    const feeBps = Number(pool.feeTier);
    const feePercentStr = parseFloat((feeBps / 100).toFixed(2)).toString() + "%";
    const maxNameLen = 50;
    const allowedSymLen = maxNameLen - feePercentStr.length - 1; // space before fee
    const maxSymbolsLength = allowedSymLen > 0 ? allowedSymLen : 0;
    const t0Name = cleanSymbol(pool.token0.name);
    const t0Sym = cleanSymbol(pool.token0.symbol);
    const t1Name = cleanSymbol(pool.token1.name);
    const t1Sym = cleanSymbol(pool.token1.symbol);
    const symbolsText = `${t0Sym.trim()}/${t1Sym.trim()}`;
    const truncatedSymbolsText = truncateString(symbolsText, maxSymbolsLength);
    const name = truncateString(`${truncatedSymbolsText} ${feePercentStr}`, 50);
    const note = `The liquidity pool contract on Uniswap v4 for ${t0Sym}/${t1Sym} (fee ${feePercentStr}).`;

    return {
      "Contract Address": `eip155:${chainId}:${pool.id}`,
      "Public Name Tag": name,
      "Project Name": "Uniswap v4",
      "UI/Website Link": "https://uniswap.org",
      "Public Note": note,
    };
  });
}


// --- main logic ---
interface GraphResponse<T> {
  data: T;
  errors?: unknown;
}

async function fetchPools(apiKey: string, lastTimestamp: number): Promise<Pool[]> {
  const resp = await fetch(endpoint(apiKey), {
    method: "POST",
    headers,
    body: JSON.stringify({ query: PAIR_QUERY, variables: { lastTimestamp } }),
  });
  if (!resp.ok) {
    throw new Error(`HTTP error: ${resp.status}`);
  }
  const json = (await resp.json()) as GraphQLResponse;
  if (json.errors) {
    json.errors.forEach((error) => {
      console.error(`GraphQL error: ${error.message}`);
    });
    throw new Error("GraphQL errors occurred: see logs for details.");
  }
  if (!json.data || !json.data.pools) {
    throw new Error("No pools data found.");
  }
  return json.data.pools as Pool[];
}


class TagService implements ITagService {
  returnTags = async (
    chainId: string,
    apiKey: string
  ): Promise<ContractTag[]> => {
    if (Number(chainId) !== 42161)
      throw new Error(`Unsupported Chain ID: ${chainId}.`);
    if (!apiKey) throw new Error("API key is required");
    let lastTimestamp: number = 0;
    let allTags: ContractTag[] = [];
    let isMore = true;
    let counter = 0;
    const seenAddr = new Set<string>();
    while (isMore) {
      let pools: Pool[];
      try {
        pools = await fetchPools(apiKey, lastTimestamp);
        const tagsForPools = transformPoolsToTags(chainId, pools).filter(tag => {
          // Ensure unique contract address
          if (seenAddr.has(tag["Contract Address"])) return false;
          seenAddr.add(tag["Contract Address"]);
          return true;
        });
        allTags.push(...tagsForPools);
        counter++;
        console.log(`Retrieved first ${counter * 1000} entries...`);
        isMore = pools.length === 1000;
        if (isMore) {
          lastTimestamp = parseInt(
            pools[pools.length - 1].createdAtTimestamp.toString(),
            10
          );
        }
      } catch (error) {
        if (isError(error)) {
          console.error(`An error occurred: ${error.message}`);
          throw new Error(`Failed fetching data: ${error}`);
        } else {
          console.error("An unknown error occurred.");
          throw new Error("An unknown error occurred during fetch operation.");
        }
      }
    }
    return allTags;
  };
}

const tagService = new TagService();
export const returnTags = tagService.returnTags;
