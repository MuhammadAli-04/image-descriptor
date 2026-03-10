const fs = require('fs');
const path = require('path');

async function analyzeImage(
    imagePath = "/Users/muhammadali/Freelance/image-descriptor/input/file_example_JPG_100kB.jpg",
    prompt = "provide me a detailed description of the image and provide at least 10 relevant tags for the image. provide me data strictly in this format: {'description': <value>, 'tags': [<value1>, <value2>, ...]}. nothing else",
    model = "llama3.2-vision:11b"
) {
    try {
        const imageBuffer = fs.readFileSync(imagePath);
        const base64Image = imageBuffer.toString('base64');

        const requestBody = {
            model: model,
            prompt: prompt,
            images: [base64Image],
            format: "json"
        };

        const response = await fetch(process.env.OLLAMA_BASE_URL + '/api/generate', {
            method: 'POST',
            headers: {
                'Content-Type': 'application/json',
            },
            body: JSON.stringify(requestBody)
        });

        if (!response.ok) {
            console.error('API request failed with status:', response);
            throw new Error(`API request failed: ${response.status}`);
        }

        // Read streaming response
        const reader = response.body.getReader();
        const decoder = new TextDecoder();
        let fullResponse = '';

        while (true) {
            const { done, value } = await reader.read();
            if (done) break;

            const chunk = decoder.decode(value);
            const lines = chunk.split('\n').filter(line => line.trim());

            for (const line of lines) {
                try {
                    const json = JSON.parse(line);
                    if (json.response) {
                        process.stdout.write(json.response); // Print as it arrives
                        fullResponse += json.response;
                    }
                } catch (e) {
                    // Skip invalid JSON lines
                }
            }
        }

        console.log('\n'); // New line after streaming
        return fullResponse;

    } catch (error) {
        console.error('Error analyzing image:', error.message);
        throw error;
    }
}

// Example usage
async function main() {
    try {
        const result = await analyzeImage();

        console.log('Full Response:');
        console.log(result);

    } catch (error) {
        console.error('Failed to analyze image:', error);
    }
}

// Run the example
main();