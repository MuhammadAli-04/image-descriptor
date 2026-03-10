require('dotenv').config();
const fs = require('fs');
const path = require('path');
const cron = require('node-cron');
const { analyzeImage, analyzeImageStreamed } = require('./api-caller');
const { initDB, getCollection } = require('./database');

// ─────────────────────────────────────────────────────────────────────────────
// Configuration & Constants
// ─────────────────────────────────────────────────────────────────────────────

const CONFIG = {
    inputDir: process.argv[2] || './cron-input',
    outputDir: process.argv[3] || './cron-output',
    imageExtensions: ['.jpg', '.jpeg', '.png', '.gif', '.webp', '.bmp'],
    cronSchedule: '*/5 * * * *'
};

const CACHE_SUBDIR = path.join(CONFIG.outputDir, 'cache');

// ─────────────────────────────────────────────────────────────────────────────
// Helper Functions
// ─────────────────────────────────────────────────────────────────────────────

/**
 * Ensures that all necessary directories exist.
 */
function ensureDirectories() {
    [CONFIG.inputDir, CONFIG.outputDir, CACHE_SUBDIR].forEach(dir => {
        if (!fs.existsSync(dir)) {
            fs.mkdirSync(dir, { recursive: true });
        }
    });
}

/**
 * Loads existing analysis data and unique tags.
 * @returns {{ existingAnalyses: Array, uniqueTags: Set<string>, knownFiles: Set<string> }}
 */
function loadState() {
    const allJsonPath = path.join(CONFIG.outputDir, 'all_analyses.json');
    const uniqueTagsPath = path.join(CONFIG.outputDir, 'unique_tags.json');

    let existingAnalyses = [];
    const knownFiles = new Set();
    const uniqueTags = new Set();

    if (fs.existsSync(allJsonPath)) {
        try {
            const content = fs.readFileSync(allJsonPath, 'utf8');
            existingAnalyses = JSON.parse(content);
            existingAnalyses.forEach(item => {
                if (item.filePath) {
                    const normPath = path.normalize(item.filePath);
                    knownFiles.add(normPath);
                }
            });
            console.log(`Loaded ${existingAnalyses.length} previous analyses`);
        } catch (e) {
            console.warn(`Could not parse existing all_analyses.json – starting fresh`);
            existingAnalyses = [];
        }
    }

    if (fs.existsSync(uniqueTagsPath)) {
        try {
            const tags = JSON.parse(fs.readFileSync(uniqueTagsPath, 'utf8'));
            tags.forEach(t => uniqueTags.add(t));
            console.log(`Loaded ${uniqueTags.size} existing unique tags`);
        } catch (e) {
            console.warn(`Could not parse unique_tags.json – starting fresh`);
        }
    }

    return { existingAnalyses, uniqueTags, knownFiles };
}

/**
 * Saves the merged analysis results and unique tags to disk.
 * @param {Array} allAnalyses
 * @param {Set<string>} uniqueTags
 */
function saveState(allAnalyses, uniqueTags) {
    const allJsonPath = path.join(CONFIG.outputDir, 'all_analyses.json');
    const uniqueTagsPath = path.join(CONFIG.outputDir, 'unique_tags.json');

    fs.writeFileSync(allJsonPath, JSON.stringify(allAnalyses, null, 2));
    const finalTags = Array.from(uniqueTags);
    fs.writeFileSync(uniqueTagsPath, JSON.stringify(finalTags, null, 2));
    console.log(`Updated state: ${allAnalyses.length} analyses, ${finalTags.length} unique tags.`);
}

/**
 * Generates the prompt string for image analysis.
 * @param {Set<string>} uniqueTags
 * @returns {string}
 */
function getPrompt(uniqueTags) {
    const existingTags = Array.from(uniqueTags);
    const tagsExample = existingTags.length > 0 ? JSON.stringify(existingTags) : "[]";

    return `Analyze the provided image carefully and respond **ONLY** with valid JSON in this exact format. ` +
        `Do NOT include any explanations, markdown, code fences, extra text, or anything outside the JSON object.\n\n` +
        `{\n` +
        `  "description": "A detailed, clear, and comprehensive textual description of the entire image content",\n` +
        `  "tags": ["tag1", "tag2", "tag3", ...],\n` +
        `  "objects": ["object1", "object2", ...],\n` +
        `  "people": {"count": 0, "attributes": ["attribute1", ...]},\n` +
        `  "scene": {"type": "indoor/outdoor/unknown", "location": "specific location type if identifiable"},\n` +
        `  "activities": ["activity1", "activity2", ...],\n` +
        `  "mood": ["mood1", "mood2", ...],\n` +
        `  "colors": {"dominant": ["color1", "color2", "color3"], "accent": ["color1", ...]},\n` +
        `  "time_context": {"time_of_day": "day/night/dawn/dusk/unknown", "season": "spring/summer/fall/winter/unknown"},\n` +
        `  "text_content": ["any visible text or signs"],\n` +
        `  "composition": {"orientation": "portrait/landscape/square", "style": "photo/illustration/screenshot/document/other"}\n` +
        `}\n\n` +
        `**Detailed Field Instructions:**\n\n` +
        `1. **description**: Comprehensive 2-3 sentence description of what's in the image.\n\n` +
        `2. **tags**: At least 10 short, descriptive keywords (1-4 words).\n` +
        `   - Reuse relevant tags from: ${tagsExample}\n` +
        `   - Add new tags as needed to reach 10+ tags\n` +
        `   - Order from most to least relevant\n` +
        `   - Skip irrelevant provided tags\n\n` +
        `3. **objects**: List all significant objects, items, or things visible (e.g., 'laptop', 'coffee cup', 'tree', 'car').\n` +
        `   - Include 0-15 most prominent objects\n` +
        `   - Use empty array [] if no distinct objects\n\n` +
        `4. **people**: Information about people in the image.\n` +
        `   - count: exact number of people visible (0 if none)\n` +
        `   - attributes: if people present, describe them (e.g., 'children', 'wearing formal attire', 'smiling', 'group photo')\n` +
        `   - Use empty array [] for attributes if no people\n\n` +
        `5. **scene**: Context about the setting.\n` +
        `   - type: 'indoor', 'outdoor', or 'unknown'\n` +
        `   - location: specific type like 'beach', 'office', 'kitchen', 'park', 'street', 'mountain', etc. Use 'unknown' if unclear\n\n` +
        `6. **activities**: Actions or events happening (e.g., 'eating', 'playing sports', 'working', 'celebrating', 'traveling').\n` +
        `   - Use empty array [] if no clear activity\n\n` +
        `7. **mood**: Emotional tone or atmosphere (e.g., 'happy', 'peaceful', 'energetic', 'serious', 'playful', 'romantic').\n` +
        `   - Include 1-3 mood descriptors\n` +
        `   - Use empty array [] if mood is unclear\n\n` +
        `8. **colors**: Color palette of the image.\n` +
        `   - dominant: 2-4 most prominent colors (e.g., 'blue', 'green', 'red', 'white', 'golden')\n` +
        `   - accent: 0-2 notable accent colors if any\n\n` +
        `9. **time_context**: Temporal indicators.\n` +
        `   - time_of_day: 'day', 'night', 'dawn', 'dusk', or 'unknown'\n` +
        `   - season: 'spring', 'summer', 'fall', 'winter', or 'unknown' (based on foliage, weather, clothing)\n\n` +
        `10. **text_content**: Any visible text, signs, labels, or written content in the image.\n` +
        `    - Include exact text if readable\n` +
        `    - Use empty array [] if no text visible\n\n` +
        `11. **composition**: Technical/formal aspects.\n` +
        `    - orientation: 'portrait', 'landscape', or 'square'\n` +
        `    - style: 'photo' (real photograph), 'illustration', 'screenshot', 'document', 'diagram', 'meme', or 'other'\n\n` +
        `**Important Rules:**\n` +
        `- Use empty arrays [] for list fields when nothing applies\n` +
        `- Use 'unknown' for single-value fields when unclear\n` +
        `- Be accurate and specific; avoid guessing if uncertain\n` +
        `- Output **only** the JSON object — nothing before or after it`;
}

/**
 * Analyses a single image file, either loading from cache or calling the AI model.
 * @param {string} filename - The name of the file to analyze.
 * @param {Set<string>} uniqueTags - The set of known unique tags.
 * @returns {Promise<{analysis: Object|null, fromCache: boolean}>}
 */
async function analyzeImageFile(filename, uniqueTags) {
    const imagePath = path.resolve(path.join(CONFIG.inputDir, filename));
    const baseFilename = path.parse(filename).name;
    const cacheFilename = `${baseFilename}.json`;
    const cachePath = path.join(CACHE_SUBDIR, cacheFilename);

    // 1. Try Cache
    if (fs.existsSync(cachePath)) {
        try {
            const cached = JSON.parse(fs.readFileSync(cachePath, 'utf8'));
            if (cached.description && Array.isArray(cached.tags)) {
                console.log(`✓ Loading from cache: ${filename}`);
                // Ensure filePath is current (in case file moved but cache remained)
                cached.filePath = imagePath;
                return { analysis: cached, fromCache: true };
            }
        } catch (e) {
            console.warn(`  Invalid cache for ${filename} – will re-analyze`);
        }
    }

    // 2. Analyze with AI
    console.log(`✓ Analyzing: ${filename}`);
    const prompt = getPrompt(uniqueTags);

    try {
        let fullResponse = "";
        const stream = analyzeImageStreamed({ imagePath, tags: Array.from(uniqueTags), prompt });
        process.stdout.write("  Streaming: ");
        for await (const chunk of stream) {
            process.stdout.write(chunk);
            fullResponse += chunk;
        }
        console.log(); // Newline

        const analysis = JSON.parse(fullResponse);
        if (!analysis.description || !Array.isArray(analysis.tags)) {
            throw new Error('Response missing required fields: description or tags');
        }

        analysis.filePath = imagePath;

        // Save to cache immediately
        fs.writeFileSync(cachePath, JSON.stringify(analysis, null, 2));
        console.log(`  Cached to: cache/${cacheFilename}`);

        return { analysis, fromCache: false };

    } catch (error) {
        console.error(`  Error analyzing ${filename}: ${error.message}`);
        // If JSON parsing fails specifically, we might want to log the raw output for debugging
        if (error.message.includes('JSON')) {
            console.error('  Raw response was not valid JSON.');
        }
        return { analysis: null, fromCache: false };
    }
}

/**
 * Stores the analysis result into the Vector Database.
 * @param {object} collection - The database collection.
 * @param {object} analysis - The analysis object.
 * @param {string} filename - The filename (used as ID).
 */
async function storeAnalysisInDB(collection, analysis, filename) {
    // Prepare rich document for embedding
    const richDocument = [
        `Description: ${analysis.description}`,
        `Tags: ${(analysis.tags || []).join(', ')}`,
        `Objects: ${(analysis.objects || []).join(', ')}`,
        `People: ${(analysis.people?.count || 0)} people, ${(analysis.people?.attributes || []).join(', ')}`,
        `Scene: ${analysis.scene?.type || 'unknown'} - ${analysis.scene?.location || 'unknown'}`,
        `Activities: ${(analysis.activities || []).join(', ')}`,
        `Mood: ${(analysis.mood || []).join(', ')}`,
        `Time: ${analysis.time_context?.time_of_day || 'unknown'}, ${analysis.time_context?.season || 'unknown'}`,
        `Colors: Dominant(${(analysis.colors?.dominant || []).join(', ')}), Accent(${(analysis.colors?.accent || []).join(', ')})`,
        `Text: ${(analysis.text_content || []).join(', ')}`,
        `Composition: ${analysis.composition?.orientation || 'unknown'}, ${analysis.composition?.style || 'unknown'}`
    ].join('\n');

    await collection.upsert({
        ids: [filename],
        documents: [richDocument],
        metadatas: [{
            filePath: analysis.filePath,
            description: analysis.description || "",
            tags: (analysis.tags || []).join(', '),
            objects: (analysis.objects || []).join(', '),
            people_count: analysis.people?.count || 0,
            people_attributes: (analysis.people?.attributes || []).join(', '),
            scene_type: analysis.scene?.type || "unknown",
            scene_location: analysis.scene?.location || "unknown",
            activities: (analysis.activities || []).join(', '),
            mood: (analysis.mood || []).join(', '),
            colors_dominant: (analysis.colors?.dominant || []).join(', '),
            colors_accent: (analysis.colors?.accent || []).join(', '),
            time_of_day: analysis.time_context?.time_of_day || "unknown",
            season: analysis.time_context?.season || "unknown",
            text_content: (analysis.text_content || []).join(', '),
            composition_orientation: analysis.composition?.orientation || "unknown",
            composition_style: analysis.composition?.style || "unknown",
            full_json: JSON.stringify(analysis)
        }]
    });
    console.log(`  Stored in Vector DB: ${filename}`);
}

// ─────────────────────────────────────────────────────────────────────────────
// Main Process
// ─────────────────────────────────────────────────────────────────────────────

let isProcessing = false;

async function processImages() {
    if (isProcessing) {
        console.log('Skipping job: Previous job is still running.');
        return;
    }

    isProcessing = true;
    console.log(`\n[${new Date().toISOString()}] Job started...`);

    try {
        ensureDirectories();

        // Check input directory
        if (!fs.existsSync(CONFIG.inputDir)) {
            console.log(`Input directory not found: ${CONFIG.inputDir}`);
            return;
        }

        // Initialize DB
        await initDB();
        const collection = await getCollection("image_analysis");

        // Scan files
        const files = fs.readdirSync(CONFIG.inputDir);
        const imageFiles = files.filter(file => {
            const ext = path.extname(file).toLowerCase();
            return CONFIG.imageExtensions.includes(ext);
        });

        if (imageFiles.length === 0) {
            console.log(`No images found in ${CONFIG.inputDir}`);
        } else {
            console.log(`Found ${imageFiles.length} image(s) in ${CONFIG.inputDir}`);

            // Load State
            const { existingAnalyses, uniqueTags, knownFiles } = loadState();
            const newAnalyses = [];

            // Process Each Image
            for (const filename of imageFiles) {
                const imagePath = path.resolve(path.join(CONFIG.inputDir, filename));
                const normPath = path.normalize(imagePath);

                // Skip if already completely processed and in state
                if (knownFiles.has(normPath)) {
                    continue;
                }

                // Analyze
                const { analysis, fromCache } = await analyzeImageFile(filename, uniqueTags);

                if (analysis) {
                    // Update Tags
                    if (Array.isArray(analysis.tags)) {
                        analysis.tags.forEach(tag => uniqueTags.add(tag));
                    }

                    // DB Store (do this for both cached and new to ensure DB is in sync, 
                    // or optimizing to only do it if not in DB is possible, but safer to upsert)
                    // Note: original logic did upsert every time we loaded from cache OR analyzed.
                    // We'll keep that behavior for robustness.
                    try {
                        await storeAnalysisInDB(collection, analysis, filename);
                    } catch (dbErr) {
                        console.error(`  DB Error for ${filename}: ${dbErr.message}`);
                    }

                    newAnalyses.push(analysis);
                    knownFiles.add(normPath);

                    console.log(`  Description length: ${analysis.description?.length || 0} chars`);
                    console.log(`  Tags count: ${analysis.tags?.length || 0}`);
                }
            }

            // Save Final State
            if (newAnalyses.length > 0) {
                const finalAnalyses = [...existingAnalyses, ...newAnalyses];
                saveState(finalAnalyses, uniqueTags);
                console.log(`\nAppended ${newAnalyses.length} new analyses.`);
            } else {
                console.log(`\nNo newly processed images to append.`);
            }

            console.log(`✓ Result check complete`);
        }

    } catch (err) {
        console.error('Fatal error in job:', err);
    } finally {
        isProcessing = false;
        console.log(`[${new Date().toISOString()}] Job finished.`);
    }
}

// ─────────────────────────────────────────────────────────────────────────────
// Scheduler
// ─────────────────────────────────────────────────────────────────────────────

console.log(`Starting Image Watcher Service...`);
console.log(`Monitoring directory: ${path.resolve(CONFIG.inputDir)}`);
console.log(`Schedule: ${CONFIG.cronSchedule}`);

cron.schedule(CONFIG.cronSchedule, () => {
    processImages();
});

// Run immediately upon start
processImages();