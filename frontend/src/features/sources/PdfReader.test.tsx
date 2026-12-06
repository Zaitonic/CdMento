import { afterEach, expect, it, vi } from "vitest";
import { render, screen } from "@testing-library/react";

const { getDocument } = vi.hoisted(() => ({ getDocument: vi.fn() }));

vi.mock("pdfjs-dist", () => ({
  getDocument,
  GlobalWorkerOptions: { workerSrc: "" },
  TextLayer: class {
    render() {
      return Promise.resolve();
    }
    cancel() {}
  },
}));

import PdfReader from "./PdfReader";

afterEach(() => {
  vi.unstubAllGlobals();
  getDocument.mockReset();
});

it("loads PDF.js from copied binary data without fetching a blob URL", async () => {
  const page = {
    getViewport: () => ({ width: 100, height: 150 }),
    render: () => ({ promise: Promise.resolve(), cancel: vi.fn() }),
    getTextContent: () => Promise.resolve({}),
  };
  const pdf = {
    numPages: 1,
    getPage: () => Promise.resolve(page),
  };
  getDocument.mockReturnValue({
    promise: Promise.resolve(pdf),
    destroy: vi.fn(),
  });
  vi.stubGlobal(
    "ResizeObserver",
    class {
      observe() {}
      disconnect() {}
    },
  );
  const data = new Uint8Array([37, 80, 68, 70]);

  render(<PdfReader data={data} name="Chapter.pdf" />);

  expect(await screen.findByRole("img", { name: "Chapter.pdf, page 1" })).toBeTruthy();
  expect(getDocument).toHaveBeenCalledWith({
    data: expect.any(Uint8Array),
    enableXfa: false,
  });
  const passedData = getDocument.mock.calls[0][0].data;
  expect(passedData).not.toBe(data);
  expect(passedData).toEqual(data);
  expect(getDocument.mock.calls[0][0]).not.toHaveProperty("url");
});
