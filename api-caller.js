const { Ollama } = require('ollama');
const { Agent, setGlobalDispatcher } = require("undici");
const fs = require('fs');
const path = require('path');

async function analyzeImage({
    imagePath,
    tags = [],
    prompt = "Analyze the provided image carefully and respond **ONLY** with valid JSON in this exact format. " +
    "Do NOT include any explanations, markdown, code fences, extra text, or anything outside the JSON object.\n\n" +
    "{\n" +
    '  "description": "A detailed, clear, and comprehensive textual description of the entire image content",\n' +
    '  "tags": ["tag1", "tag2", "tag3", ...]  // list of at least 10 short, descriptive keywords or phrases\n' +
    "}\n\n" +
    "Rules for tags:\n" +
    "- Reuse as many of the following provided tags as are clearly relevant to the image content: " +
    (tags.length > 0 ? JSON.stringify(tags) : "[]") + "\n" +
    "- You MUST include at least 10 tags in total.\n" +
    "- You MAY add new relevant tags if needed to reach at least 10 or to better describe the image.\n" +
    "- Remove or skip any provided tags that are clearly irrelevant to what is actually shown in the image.\n" +
    "- Tags should be short, meaningful keywords or short phrases (1–4 words).\n" +
    "- Order tags from most to least relevant if possible.\n\n" +
    "Output **only** the JSON object — nothing before or after it.",
    model = "llama3.2-vision:11b" // vision model
    // qwen3-embedding:8b // embedding model
    // model = "qwen3-vl:8b" // vision model

}) {
    try {
        console.log(">>>>>>>Sending image for analysis with path:", imagePath);

        const fetchWithTimeout = (url, init = {}) => {
            const controller = new AbortController()
            const timeoutId = setTimeout(() => controller.abort(), 6000000) // 100 minutes

            return fetch(url, {
                ...init,
                signal: init.signal || controller.signal
            }).finally(() => clearTimeout(timeoutId))
        }

        setGlobalDispatcher(
            new Agent({
                // connectTimeout and bodyTimeout could be set as well if they cause issues
                headersTimeout: 30 * 60_000, // 15 min header timeout
            })
        );

        const ollamaClient = new Ollama({
            host: process.env.OLLAMA_BASE_URL,
        });

        // Use ollama.chat() instead of raw fetch
        const response = await ollamaClient.chat({
            model: model,
            messages: [{
                role: 'user',
                content: prompt,
                images: [imagePath]
            }],
            stream: false,
            options: {
                temperature: 0.0,
                num_ctx: 4096
            },
            // Uncomment for JSON format enforcement:
            format: "json",
            // For stricter control, you can replace "json" with a schema object:
            // format: {
            //     type: "json_schema",
            //     json_schema: {
            //         name: "image_analysis",
            //         strict: true,
            //         schema: {
            //             type: "object",
            //             properties: {
            //                 description: { type: "string" },
            //                 tags: { type: "array", items: { type: "string" } }
            //             },
            //             required: ["description", "tags"],
            //             additionalProperties: false
            //         }
            //     }
            // }
        });

        const rawOutput = response.message.content.trim();

        let structuredResult;
        try {
            structuredResult = JSON.parse(rawOutput);
        } catch (parseError) {
            console.error('Failed to parse model output as JSON:', parseError);
            console.log('Raw output was:', rawOutput);
            throw new Error('Model did not return valid JSON');
        }

        // Validate the structure
        if (!structuredResult.description || !Array.isArray(structuredResult.tags)) {
            throw new Error('Response missing required fields: description or tags');
        }

        console.log('Structured Result:');
        console.log(JSON.stringify(structuredResult, null, 2));

        return structuredResult;

    } catch (error) {
        console.error('Error analyzing image:', error);
        throw error;
    }
}


async function* analyzeImageStreamed({
    imagePath,
    tags = [],
    prompt = "Analyze the provided image carefully and respond **ONLY** with valid JSON in this exact format. " +
    "Do NOT include any explanations, markdown, code fences, extra text, or anything outside the JSON object.\n\n" +
    "{\n" +
    '  "description": "A detailed, clear, and comprehensive textual description of the entire image content",\n' +
    '  "tags": ["tag1", "tag2", "tag3", ...]  // list of at least 10 short, descriptive keywords or phrases\n' +
    "}\n\n" +
    "Rules for tags:\n" +
    "- Reuse as many of the following provided tags as are clearly relevant to the image content: " +
    (tags.length > 0 ? JSON.stringify(tags) : "[]") + "\n" +
    "- You MUST include at least 10 tags in total.\n" +
    "- You MAY add new relevant tags if needed to reach at least 10 or to better describe the image.\n" +
    "- Remove or skip any provided tags that are clearly irrelevant to what is actually shown in the image.\n" +
    "- Tags should be short, meaningful keywords or short phrases (1–4 words).\n" +
    "- Order tags from most to least relevant if possible.\n\n" +
    "Output **only** the JSON object — nothing before or after it.",
    model = "llama3.2-vision:11b"
}) {
    try {
        console.log(">>>>>>>Streaming analysis for image:", imagePath);

        setGlobalDispatcher(
            new Agent({
                headersTimeout: 30 * 60_000,
            })
        );

        const ollamaClient = new Ollama({
            host: process.env.OLLAMA_BASE_URL,
        });

        const response = await ollamaClient.chat({
            model: model,
            messages: [{
                role: 'user',
                content: prompt,
                images: [imagePath]
            }],
            stream: true,
            options: {
                temperature: 0.0,
            },
            format: "json",
        });

        for await (const part of response) {
            yield part.message.content;
        }

    } catch (error) {
        console.error('Error analyzing image stream:', error);
        throw error;
    }
}

module.exports = { analyzeImage, analyzeImageStreamed };