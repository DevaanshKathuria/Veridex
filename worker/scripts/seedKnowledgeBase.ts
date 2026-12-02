import fs from "node:fs/promises";
import path from "node:path";
import crypto from "node:crypto";

import { Client as ElasticsearchClient } from "@elastic/elasticsearch";
import { Pinecone } from "@pinecone-database/pinecone";
import { loadEnv } from "@veridex/shared";
import axios from "axios";
import IORedis from "ioredis";

loadEnv();

type SeedChunk = {
  chunkId: string;
  chunkText: string;
  source: string;
  sourceType: "encyclopedia" | "official" | "news" | "curated" | "debunk";
  sourceUrl: string;
  reliabilityTier: 1 | 2 | 3;
  publicationDate: string | null;
  topicTags: string[];
  language: string;
};

type FactSeed = { id: string; text: string; source: string; url: string };
type FalsehoodSeed = {
  id: string;
  claim: string;
  verdict: string;
  debunkSource: string;
  debunkUrl: string;
  explanation: string;
};

const REDIS_URL = process.env.REDIS_URL ?? "redis://127.0.0.1:6379";
const ELASTICSEARCH_URL = process.env.ELASTICSEARCH_URL ?? "http://127.0.0.1:9200";
const PINECONE_API_KEY = process.env.PINECONE_API_KEY ?? "";
const PINECONE_INDEX_NAME = process.env.PINECONE_INDEX_NAME ?? "veridex-kb";
const PINECONE_NAMESPACE = "kb-v1";
const AI_API_KEY = process.env.AI_API_KEY ?? process.env.OPENAI_API_KEY ?? "";
const AI_BASE_URL = (process.env.AI_BASE_URL ?? process.env.OPENAI_BASE_URL ?? "https://api.openai.com/v1").replace(/\/$/, "");
const EMBEDDING_PROVIDER = (process.env.EMBEDDING_PROVIDER ?? "openai").toLowerCase();
const EMBEDDING_MODEL = process.env.EMBEDDING_MODEL ?? "text-embedding-3-small";
const EMBEDDING_DIMENSIONS = Number(process.env.EMBEDDING_DIMENSIONS ?? 384);
const FORCE_REEMBED = ["1", "true", "yes"].includes((process.env.FORCE_REEMBED ?? "false").toLowerCase());
const EVIDENCE_INDEX = "veridex-evidence";
const EMBEDDING_CACHE_TTL_SECONDS = 604_800; // 7 days, matching ml/app/cache.py

const redis = new IORedis(REDIS_URL, { maxRetriesPerRequest: null });
const es = new ElasticsearchClient({ node: ELASTICSEARCH_URL });
const pinecone = PINECONE_API_KEY ? new Pinecone({ apiKey: PINECONE_API_KEY }) : null;

const wikipediaTopics = [
  "Joe Biden", "Vladimir Putin", "Narendra Modi", "Xi Jinping", "Emmanuel Macron", "Olaf Scholz", "Giorgia Meloni",
  "Fumio Kishida", "Luiz Inacio Lula da Silva", "Justin Trudeau", "Volodymyr Zelenskyy", "Recep Tayyip Erdogan",
  "Mohammed bin Salman", "United States", "India", "China", "Russia", "Germany", "France", "Brazil", "Japan",
  "United Kingdom", "Australia", "Canada", "South Korea", "Mexico", "Indonesia", "South Africa", "Nigeria",
  "Apple Inc.", "Google", "Microsoft", "Amazon (company)", "Tesla, Inc.", "SpaceX", "OpenAI", "Meta Platforms",
  "Nvidia", "TSMC", "Climate change", "COVID-19", "MRNA vaccine", "CRISPR", "Quantum computing", "Nuclear fusion",
  "World War II", "Cold War", "2008 financial crisis", "September 11 attacks", "French Revolution",
  "Industrial Revolution", "Gross domestic product", "Inflation", "Interest rate", "Federal Reserve", "International Monetary Fund",
  "World Bank", "World Health Organization", "Cancer", "Diabetes", "Malaria", "HIV/AIDS", "Antibiotic", "Internet",
  "Artificial intelligence", "Blockchain", "Semiconductor", "Olympic Games", "FIFA World Cup", "United Nations",
  "European Union", "NATO", "Solar System", "Earth", "Moon", "Mars", "Photosynthesis", "DNA", "Evolution",
  "Plate tectonics", "Gravity", "General relativity", "Periodic table", "Water", "Carbon dioxide", "Ozone layer",
  "Renewable energy", "Nuclear power", "Electric vehicle", "World Trade Organization", "Paris Agreement",
  "Bretton Woods system", "Treaty of Versailles", "Magna Carta", "American Civil War", "Roman Empire",
  "Ancient Egypt", "Mughal Empire", "Ottoman Empire", "Silk Road", "Black Death", "Green Revolution",
  "Human Genome Project", "Large Hadron Collider", "International Space Station", "Hubble Space Telescope",
  "James Webb Space Telescope", "Mount Everest", "Amazon River", "Nile", "Sahara", "Pacific Ocean", "Atlantic Ocean",
  "Arctic Ocean", "Antarctica", "Greenland", "Tokyo", "Delhi", "Paris", "London", "Washington, D.C.", "Berlin",
  "Canberra", "Ottawa", "Seoul", "Brasilia", "Beijing", "Moscow", "New York City", "Los Angeles", "Mumbai",
  "Euro", "United States dollar", "Japanese yen", "Pound sterling", "Renminbi", "Bitcoin", "Ethereum",
  "Machine learning", "Deep learning", "Neural network", "Computer virus", "World Wide Web", "Linux", "Android (operating system)",
  "IOS", "Cloud computing", "5G", "Wi-Fi", "GPS", "Bluetooth", "USB", "HTML", "JavaScript", "Python (programming language)",
  "C (programming language)", "TypeScript", "PostgreSQL", "MongoDB", "Redis", "Elasticsearch", "Pinecone (vector database)",
  "Tuberculosis", "Measles", "Polio", "Smallpox", "Vaccination", "Insulin", "Penicillin", "Aspirin", "Hypertension",
  "Alzheimer's disease", "Parkinson's disease", "Cholera", "Ebola", "Zika fever", "SARS-CoV-2", "UNESCO",
  "UNICEF", "Red Cross", "OPEC", "G7", "G20", "ASEAN", "African Union", "Mercosur", "NAFTA", "USMCA",
  "Apollo 11", "Artemis program", "Sputnik 1", "Yuri Gagarin", "Neil Armstrong", "Marie Curie", "Albert Einstein",
  "Isaac Newton", "Charles Darwin", "Ada Lovelace", "Alan Turing", "Rosalind Franklin", "Nelson Mandela",
  "Mahatma Gandhi", "Martin Luther King Jr.", "Abraham Lincoln", "George Washington", "Winston Churchill",
  "Florence Nightingale", "Mother Teresa", "Malala Yousafzai", "Rosa Parks", "Katherine Johnson",
];

const countryCodes = [
  "US", "CN", "JP", "DE", "IN", "GB", "FR", "IT", "CA", "BR", "RU", "KR", "AU", "ES", "MX", "ID", "NL", "SA", "TR",
  "CH", "PL", "SE", "BE", "TH", "IE", "AR", "NO", "IL", "SG", "AE", "ZA", "MY", "PH", "VN", "BD", "PK", "EG", "NG",
  "KE", "ET", "GH", "CL", "CO", "PE", "NZ", "DK", "FI", "PT", "GR", "CZ",
];

async function mapConcurrent<T, R>(items: T[], concurrency: number, fn: (item: T) => Promise<R>): Promise<R[]> {
  const results = new Array<R>(items.length);
  let cursor = 0;

  async function worker(): Promise<void> {
    while (cursor < items.length) {
      const index = cursor++;
      results[index] = await fn(items[index]);
    }
  }

  await Promise.all(Array.from({ length: Math.min(concurrency, items.length) }, () => worker()));
  return results;
}

function chunkText(text: string, maxLength = 900): string[] {
  const sentences = text.match(/[^.!?]+[.!?]+/g) ?? [text];
  const chunks: string[] = [];
  let current = "";
  for (const sentence of sentences) {
    if ((current + sentence).length > maxLength && current.trim()) {
      chunks.push(current.trim());
      current = sentence;
    } else {
      current += ` ${sentence}`;
    }
  }
  if (current.trim()) chunks.push(current.trim());
  return chunks;
}

function deterministicEmbedding(text: string): number[] {
  const vector = new Array<number>(EMBEDDING_DIMENSIONS).fill(0);
  const tokens = text.toLowerCase().match(/[a-z0-9]+/g) ?? [];
  for (const token of tokens) {
    const digest = crypto.createHash("sha256").update(token).digest();
    for (let i = 0; i < digest.length; i += 1) {
      const index = digest[i] % EMBEDDING_DIMENSIONS;
      vector[index] += digest[(i + 1) % digest.length] > 127 ? 1 : -1;
    }
  }
  const norm = Math.sqrt(vector.reduce((sum, value) => sum + value * value, 0)) || 1;
  return vector.map((value) => value / norm);
}

async function withEmbeddingRetry<T>(operation: () => Promise<T>): Promise<T> {
  let lastError: unknown;
  for (let attempt = 0; attempt < 6; attempt += 1) {
    try {
      return await operation();
    } catch (error) {
      lastError = error;
      const status = Number((error as { response?: { status?: number } })?.response?.status ?? 0);
      if (status !== 429 && status < 500) throw error;
      const retryAfter = Number((error as { response?: { headers?: Record<string, string> } })?.response?.headers?.["retry-after"] ?? 0);
      const delayMs = retryAfter > 0 ? retryAfter * 1_000 : Math.min(2 ** attempt * 1_000, 30_000);
      console.warn(`Embedding request limited (HTTP ${status || "network"}); retrying in ${delayMs / 1_000}s.`);
      await new Promise((resolve) => setTimeout(resolve, delayMs));
    }
  }
  throw lastError;
}

function embeddingCacheKey(text: string): string {
  const modelKey = `${EMBEDDING_PROVIDER}:${EMBEDDING_MODEL}:${EMBEDDING_DIMENSIONS}`;
  const hash = crypto.createHash("sha256").update(`${modelKey}:${text}`).digest("hex");
  return `emb:${hash}`;
}

async function getEmbedding(text: string): Promise<number[]> {
  if (!AI_API_KEY) {
    // Never cache deterministic fallback vectors in Redis under a live provider key.
    return deterministicEmbedding(text);
  }

  const cacheKey = embeddingCacheKey(text);
  const cached = await redis.get(cacheKey);
  if (cached) return JSON.parse(cached) as number[];

  let embedding: number[];
  if (EMBEDDING_PROVIDER === "gemini") {
    const model = EMBEDDING_MODEL.replace(/^models\//, "");
    const response = await withEmbeddingRetry(() =>
      axios.post(
        `https://generativelanguage.googleapis.com/v1beta/models/${model}:embedContent`,
        {
          model: `models/${model}`,
          content: { parts: [{ text }] },
          taskType: "RETRIEVAL_DOCUMENT",
          outputDimensionality: EMBEDDING_DIMENSIONS,
        },
        { headers: { "x-goog-api-key": AI_API_KEY }, timeout: 30_000 },
      ),
    );
    const raw = response.data.embedding.values as number[];
    const norm = Math.sqrt(raw.reduce((sum, value) => sum + value * value, 0)) || 1;
    embedding = raw.map((value) => value / norm);
  } else {
    const response = await withEmbeddingRetry(() =>
      axios.post(
        `${AI_BASE_URL}/embeddings`,
        { model: EMBEDDING_MODEL, input: text, dimensions: EMBEDDING_DIMENSIONS },
        { headers: { Authorization: `Bearer ${AI_API_KEY}` }, timeout: 30_000 },
      ),
    );
    embedding = response.data.data[0].embedding as number[];
  }

  await redis.set(cacheKey, JSON.stringify(embedding), "EX", EMBEDDING_CACHE_TTL_SECONDS);
  return embedding;
}

async function ensureElasticsearchIndex(): Promise<void> {
  const exists = await es.indices.exists({ index: EVIDENCE_INDEX });
  if (exists) return;
  await es.indices.create({
    index: EVIDENCE_INDEX,
    mappings: {
      properties: {
        chunkId: { type: "keyword" },
        chunkText: { type: "text", analyzer: "english" },
        source: { type: "keyword" },
        sourceType: { type: "keyword" },
        sourceUrl: { type: "keyword" },
        reliabilityTier: { type: "integer" },
        publicationDate: { type: "date" },
        topicTags: { type: "keyword" },
        language: { type: "keyword" },
      },
    },
  });
}

async function pineconeExistsBatch(chunkIds: string[]): Promise<Set<string>> {
  const existing = new Set<string>();
  if (!pinecone || FORCE_REEMBED || chunkIds.length === 0) return existing;
  const index = pinecone.index(PINECONE_INDEX_NAME).namespace(PINECONE_NAMESPACE);

  for (let i = 0; i < chunkIds.length; i += 100) {
    const batch = chunkIds.slice(i, i + 100);
    try {
      const result = await (index as unknown as { fetch: (ids: string[]) => Promise<{ records?: Record<string, unknown> }> }).fetch(batch);
      for (const id of Object.keys(result.records ?? {})) {
        existing.add(id);
      }
    } catch {
      // Fall through and upsert if fetch fails.
    }
  }
  return existing;
}

async function bulkIndexElasticsearch(chunks: SeedChunk[]): Promise<void> {
  for (let i = 0; i < chunks.length; i += 200) {
    const batch = chunks.slice(i, i + 200);
    const operations = batch.flatMap((chunk) => [
      { index: { _index: EVIDENCE_INDEX, _id: chunk.chunkId } },
      chunk,
    ]);
    await es.bulk({ operations });
  }
}

async function wikipediaChunks(): Promise<SeedChunk[]> {
  const topics = Array.from(new Set(wikipediaTopics)).slice(0, 500);
  const nested = await mapConcurrent(topics, 8, async (title): Promise<SeedChunk[]> => {
    try {
      const slug = encodeURIComponent(title.replace(/ /g, "_"));
      const response = await axios.get(`https://en.wikipedia.org/api/rest_v1/page/summary/${slug}`, { timeout: 4_000 });
      const extract = String(response.data.extract ?? "");
      if (!extract) return [];
      return chunkText(extract).map((text, index) => ({
        chunkId: `wiki-${crypto.createHash("sha1").update(`${title}-${index}`).digest("hex")}`,
        chunkText: text,
        source: "Wikipedia",
        sourceType: "encyclopedia" as const,
        sourceUrl: response.data.content_urls?.desktop?.page ?? `https://en.wikipedia.org/wiki/${slug}`,
        reliabilityTier: 1 as const,
        publicationDate: null,
        topicTags: ["wikipedia", title.toLowerCase()],
        language: "en",
      }));
    } catch {
      console.warn(`Wikipedia fetch skipped: ${title}`);
      return [];
    }
  });
  return nested.flat();
}

async function worldBankChunks(): Promise<SeedChunk[]> {
  const results = await mapConcurrent(countryCodes, 8, async (code): Promise<SeedChunk | null> => {
    try {
      const url = `https://api.worldbank.org/v2/country/${code}/indicator/NY.GDP.MKTP.CD?format=json&per_page=5`;
      const response = await axios.get(url, { timeout: 4_000 });
      const rows = Array.isArray(response.data?.[1]) ? response.data[1] : [];
      const latest = rows.find((row: { value?: number | null }) => row.value);
      if (!latest) return null;
      return {
        chunkId: `worldbank-gdp-${code}-${latest.date}`,
        chunkText: `According to the World Bank, ${latest.country.value} had a GDP of ${latest.value} current US dollars in ${latest.date}.`,
        source: "World Bank",
        sourceType: "official",
        sourceUrl: url,
        reliabilityTier: 1,
        publicationDate: `${latest.date}-01-01`,
        topicTags: ["world-bank", "gdp", code.toLowerCase()],
        language: "en",
      };
    } catch {
      console.warn(`World Bank fetch skipped: ${code}`);
      return null;
    }
  });
  return results.filter((item): item is SeedChunk => item !== null);
}

async function rssChunks(feedUrl: string, source: string, limit: number): Promise<SeedChunk[]> {
  try {
    const response = await axios.get(feedUrl, { timeout: 10_000 });
    const items = [...String(response.data).matchAll(/<item>([\s\S]*?)<\/item>/g)].slice(0, limit);
    return items
      .map((match, index) => {
        const item = match[1];
        const title =
          item.match(/<title><!\[CDATA\[(.*?)\]\]><\/title>|<title>(.*?)<\/title>/)?.[1] ??
          item.match(/<title>(.*?)<\/title>/)?.[1] ??
          "";
        const description =
          item.match(/<description><!\[CDATA\[(.*?)\]\]><\/description>/)?.[1] ??
          item.match(/<description>(.*?)<\/description>/)?.[1] ??
          "";
        const link = item.match(/<link>(.*?)<\/link>/)?.[1] ?? feedUrl;
        const pubDate = item.match(/<pubDate>(.*?)<\/pubDate>/)?.[1];
        return {
          chunkId: `${source.toLowerCase().replace(/\W+/g, "-")}-${crypto.createHash("sha1").update(`${title}-${index}`).digest("hex")}`,
          chunkText: `${title}. ${description.replace(/<[^>]+>/g, "")}`.trim(),
          source,
          sourceType: "news",
          sourceUrl: link,
          reliabilityTier: 2,
          publicationDate: pubDate ? new Date(pubDate).toISOString() : null,
          topicTags: ["news", source.toLowerCase()],
          language: "en",
        } satisfies SeedChunk;
      })
      .filter((chunk) => chunk.chunkText.length > 20);
  } catch {
    console.warn(`${source} RSS unavailable; skipping feed.`);
    return [];
  }
}

async function loadJson<T>(filename: string): Promise<T[]> {
  const file = await fs.readFile(path.join(__dirname, "..", "data", filename), "utf8");
  return JSON.parse(file) as T[];
}

async function localDataChunks(): Promise<SeedChunk[]> {
  const [facts, falsehoods, whoFacts] = await Promise.all([
    loadJson<FactSeed>("fact-seeds.json"),
    loadJson<FalsehoodSeed>("known-falsehoods.json"),
    loadJson<FactSeed>("who-facts.json"),
  ]);

  const factChunks = [...facts, ...whoFacts].map((fact) => ({
    chunkId: fact.id,
    chunkText: fact.text,
    source: fact.source,
    sourceType: fact.source === "WHO" ? "official" : "curated",
    sourceUrl: fact.url,
    reliabilityTier: fact.source === "WHO" ? 1 : 3,
    publicationDate: null,
    topicTags: ["curated-fact"],
    language: "en",
  })) satisfies SeedChunk[];

  const falsehoodChunks = falsehoods.map((item) => ({
    chunkId: item.id,
    chunkText: `False claim: ${item.claim} Debunk: ${item.explanation}`,
    source: item.debunkSource,
    sourceType: "debunk",
    sourceUrl: item.debunkUrl,
    reliabilityTier: 3,
    publicationDate: null,
    topicTags: ["known-falsehood", item.verdict.toLowerCase()],
    language: "en",
  })) satisfies SeedChunk[];

  return [...factChunks, ...falsehoodChunks];
}

async function main(): Promise<void> {
  await ensureElasticsearchIndex();

  console.log("Loading seed sources...");
  const sourceSets = await Promise.all([
    wikipediaChunks(),
    worldBankChunks(),
    rssChunks("https://feeds.reuters.com/reuters/topNews", "Reuters", 100),
    rssChunks("https://rss.ap.org/feed", "AP News", 50),
    localDataChunks(),
  ]);
  const chunks = sourceSets.flat();

  console.log(`Prepared ${chunks.length} chunks. Pinecone ${pinecone ? "enabled" : "skipped (missing PINECONE_API_KEY)"}.`);
  await bulkIndexElasticsearch(chunks);
  await es.indices.refresh({ index: EVIDENCE_INDEX });

  const existingIds = await pineconeExistsBatch(chunks.map((chunk) => chunk.chunkId));
  const pendingPinecone = pinecone ? chunks.filter((chunk) => !existingIds.has(chunk.chunkId)) : [];
  const skipped = chunks.length - pendingPinecone.length;

  let inserted = 0;
  if (pinecone && pendingPinecone.length > 0) {
    const index = pinecone.index(PINECONE_INDEX_NAME).namespace(PINECONE_NAMESPACE);
    for (let i = 0; i < pendingPinecone.length; i += 25) {
      const batch = pendingPinecone.slice(i, i + 25);
      const embeddings = await mapConcurrent(batch, 4, (chunk) => getEmbedding(chunk.chunkText));
      await index.upsert({
        records: batch.map((chunk, idx) => ({
          id: chunk.chunkId,
          values: embeddings[idx],
          metadata: {
            chunkText: chunk.chunkText,
            source: chunk.source,
            sourceType: chunk.sourceType,
            sourceUrl: chunk.sourceUrl,
            reliabilityTier: chunk.reliabilityTier,
            publicationDate: chunk.publicationDate ?? "",
            topicTags: chunk.topicTags,
            language: chunk.language,
          },
        })),
      });
      inserted += batch.length;
      console.log(`Upserted ${inserted}/${pendingPinecone.length} Pinecone vectors...`);
    }
  }

  console.log(`Knowledge base seed complete. Indexed ${chunks.length} ES docs; Pinecone inserted ${inserted}, skipped ${skipped}.`);
  await redis.quit();
}

main().catch(async (error) => {
  console.error("Knowledge base seed failed", error);
  await redis.quit().catch(() => undefined);
  process.exit(1);
});
