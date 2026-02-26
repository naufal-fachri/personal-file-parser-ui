# Personal File Parser UI

A modern, responsive frontend interface for a document ingestion and analysis pipeline. Built with **Next.js** and **TypeScript**, this application provides real-time visualization of document processing stages (OCR, chunking, embedding) and allows users to inspect extracted text and preview files.

## ✨ Key Features

* **Multi-File Ingestion:** Drag-and-drop support for PDF, Word (.doc/x), PowerPoint (.ppt/x), and Images.
* **Real-time Pipeline Tracking:** Connects to a backend stream to visualize processing stages:
    * Reading & Extraction
    * Chunking
    * Vector Indexing (Upserting)
    * MinIO Uploading
* **Document Preview:**
    * **PDF:** Integrated iframe viewer.
    * **Images:** Canvas viewer with zoom controls (25% - 400%).
    * **Office Docs:** Metadata and download cards.
* **OCR Inspection:** Dedicated tab to view extracted text with pagination logic.
* **Zero-Dependency Styling:** Fully custom UI built with CSS variables and `styled-jsx` (no heavy CSS frameworks).
* **Theming:** Native Dark/Light mode toggle with persistence.

## 🛠 Tech Stack

* **Framework:** [Next.js](https://nextjs.org/) (App Router)
* **Language:** TypeScript
* **State Management:** React Hooks (`useState`, `useReducer` pattern via callbacks)
* **Runtime & Package Manager:** [Bun](https://bun.sh/)
* **Environment Management:** [nvm](https://github.com/nvm-sh/nvm) (Node Version Manager)

## 🚀 Getting Started

### Prerequisites

To run this project, you need to install `nvm` (to manage Node.js versions) and `bun` (as the runtime and package manager).

#### 1. Installing `nvm` (Node Version Manager)
If you don't have `nvm` installed, you can install it using the official script. You can use either `curl` or `wget`. 

**Using curl:**
```bash
curl -o- [https://raw.githubusercontent.com/nvm-sh/nvm/v0.40.1/install.sh](https://raw.githubusercontent.com/nvm-sh/nvm/v0.40.1/install.sh) | bash

```

**Using wget:**

```bash
wget -qO- [https://raw.githubusercontent.com/nvm-sh/nvm/v0.40.1/install.sh](https://raw.githubusercontent.com/nvm-sh/nvm/v0.40.1/install.sh) | bash

```

*(Note: Check the [official nvm repository](https://github.com/nvm-sh/nvm) for the latest version number if `v0.40.1` is outdated).*

**Activate nvm:**
The script above usually adds the environment variables to your profile file (`~/.bash_profile`, `~/.zshrc`, `~/.profile`, or `~/.bashrc`). To start using it immediately without restarting your terminal, run:

```bash
export NVM_DIR="$([ -z "${XDG_CONFIG_HOME-}" ] && printf %s "${HOME}/.nvm" || printf %s "${XDG_CONFIG_HOME}/nvm")"
[ -s "$NVM_DIR/nvm.sh" ] && \. "$NVM_DIR/nvm.sh"

```

Verify the installation:

```bash
nvm -v

```

#### 2. Installing `bun`

Install Bun globally on your system:

```bash
curl -fsSL [https://bun.sh/install](https://bun.sh/install) | bash

```

### Installation & Setup

1. **Clone the repository:**
```bash
git clone [https://github.com/yourusername/personal-file-parser-ui.git](https://github.com/yourusername/personal-file-parser-ui.git)
cd personal-file-parser-ui

```


2. **Set your Node version:**
Use `nvm` to install and use the recommended Node version (e.g., v20+).
```bash
nvm install 20
nvm use 20

```


*(Optional: If the project has an `.nvmrc` file, simply run `nvm install` followed by `nvm use`)*
3. **Install dependencies using Bun:**
```bash
bun install

```


4. **Configuration:**
Create a `.env.local` file in the root directory to point to your backend service.
```bash
# Defaults to http://localhost:8002 if not set (file-parser-backend-api)
NEXT_PUBLIC_API_URL=http://localhost:8002

```


5. **Run the development server:**
```bash
bun dev

```


6. Open [http://localhost:3000](https://www.google.com/search?q=http://localhost:3000) in your browser.

## 🔌 API Requirements

This UI is designed to consume a specific backend API structure. Ensure your backend endpoints match the following signatures:

### 1. File Extraction (Stream)

* **Endpoint:** `POST /doc/extract`
* **Body:** `FormData` containing `file` and `user_id`.
* **Response:** Server-Sent Events (SSE) stream.
* **Stream Format:** The UI expects data lines formatted as JSON:
```json
data: {
  "stage": "reading" | "extraction" | "chunking" | "upserting" | "completed",
  "status": "processing",
  "message": "Current status message...",
  "percent": 45,
  "completed_pages": 2,
  "total_pages": 5
}

```



### 2. Get OCR Results

* **Endpoint:** `GET /doc/ocr_result/{file_id}`
* **Response:**
```json
{
  "status": true,
  "file_id": "...",
  "total_pages": 10,
  "pages": [
    { "page_index": 0, "text": "Extracted content..." }
  ]
}

```



## 📂 Project Structure

```text
├── app/
│   ├── page.tsx       # Main application logic and UI
│   ├── layout.tsx     # Root layout
│   └── globals.css    # Global resets
├── public/            # Static assets
└── ...

```

## 🎨 Theming

The application uses CSS variables for theming. You can adjust the color palette in `page.tsx` within the `<style jsx global>` block:

* **Dark Mode:** Variables starting with `--bg:#000`
* **Light Mode:** Variables starting with `--bg:#f2f2f2`

## 🤝 Contributing

Contributions, issues, and feature requests are welcome!