import { useState } from "react";
import { Badge, Box, Button, Callout, Card, Flex, Heading, Table, Text, TextField } from "@radix-ui/themes";
import { useAppStore } from "../../store/useAppStore";
import { formatCurrency } from "../../lib/format";

interface UploadedFile {
  name: string;
  size: number;
  type: string;
  // Data URL for images, first line of the file for .txt/.csv.
  previewUrl?: string;
  textPreview?: string;
}

export function InventoryPage() {
  const products = useAppStore((s) => s.products);
  const updateProductStock = useAppStore((s) => s.updateProductStock);
  const [drafts, setDrafts] = useState<Record<string, number>>({});
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [savedId, setSavedId] = useState<string | null>(null);
  // Deliberately component state, not store state: uploaded files are never
  // persisted to localStorage, so a reload clears them.
  const [upload, setUpload] = useState<UploadedFile | null>(null);
  const [uploadError, setUploadError] = useState<string | null>(null);
  // Bumped on "Clear" to remount the file input, so picking the same file again
  // still fires onChange.
  const [uploadResetKey, setUploadResetKey] = useState(0);

  // Read whatever was picked entirely in the browser with FileReader — there's
  // no server to upload to.
  function handleFileChange(file: File | undefined) {
    setUploadError(null);
    if (!file) {
      setUpload(null);
      return;
    }
    const base = { name: file.name, size: file.size, type: file.type || "unknown" };
    const reader = new FileReader();
    reader.onerror = () => setUploadError(`Could not read "${file.name}".`);
    if (file.type.startsWith("image/")) {
      reader.onload = () => setUpload({ ...base, previewUrl: String(reader.result) });
      reader.readAsDataURL(file);
    } else {
      reader.onload = () => {
        const firstLine = String(reader.result).split("\n")[0].trim();
        setUpload({ ...base, textPreview: firstLine.slice(0, 120) });
      };
      reader.readAsText(file);
    }
  }

  function draftFor(productId: string, actual: number): number {
    return drafts[productId] ?? actual;
  }

  function handleSave(productId: string) {
    const result = updateProductStock(productId, draftFor(productId, 0));
    if (!result.ok) {
      setErrors((e) => ({ ...e, [productId]: result.error }));
      return;
    }
    setErrors((e) => {
      const next = { ...e };
      delete next[productId];
      return next;
    });
    setSavedId(productId);
    setTimeout(() => setSavedId((id) => (id === productId ? null : id)), 1500);
  }

  return (
    <Box p="5">
      <Heading size="6" mb="4">
        Inventory
      </Heading>

      <Card mb="5" style={{ maxWidth: 520 }} data-testid="inventory-upload-card">
        <Flex direction="column" gap="2" align="start">
          <Heading size="3">Upload a product image</Heading>
          <Text size="2" color="gray">
            Images, .txt or .csv. Read in the browser only — nothing is uploaded anywhere and a
            reload clears it.
          </Text>
          <input
            key={uploadResetKey}
            type="file"
            accept="image/*,.txt,.csv"
            data-testid="inventory-image-input"
            onChange={(e) => handleFileChange(e.target.files?.[0])}
          />

          {upload && (
            <Flex direction="column" gap="1" data-testid="inventory-upload-summary">
              <Text size="2" data-testid="inventory-upload-filename">
                File: {upload.name}
              </Text>
              <Text size="2" data-testid="inventory-upload-size">
                Size: {upload.size} bytes
              </Text>
              <Text size="2" data-testid="inventory-upload-type">
                Type: {upload.type}
              </Text>
              {upload.previewUrl && (
                <img
                  src={upload.previewUrl}
                  alt={`Preview of ${upload.name}`}
                  data-testid="inventory-upload-preview"
                  style={{ maxWidth: 160, maxHeight: 160, borderRadius: 6 }}
                />
              )}
              {upload.textPreview !== undefined && (
                <Text size="2" color="gray" data-testid="inventory-upload-text-preview">
                  First line: {upload.textPreview}
                </Text>
              )}
              <Button
                size="1"
                variant="soft"
                color="gray"
                data-testid="inventory-upload-clear"
                onClick={() => {
                  setUpload(null);
                  setUploadError(null);
                  setUploadResetKey((key) => key + 1);
                }}
              >
                Clear
              </Button>
            </Flex>
          )}

          {uploadError && (
            <Callout.Root color="red" size="1" data-testid="inventory-upload-error">
              <Callout.Text>{uploadError}</Callout.Text>
            </Callout.Root>
          )}
        </Flex>
      </Card>

      <Table.Root data-testid="inventory-table">
        <Table.Header>
          <Table.Row>
            <Table.ColumnHeaderCell>Product</Table.ColumnHeaderCell>
            <Table.ColumnHeaderCell>Category</Table.ColumnHeaderCell>
            <Table.ColumnHeaderCell>Price</Table.ColumnHeaderCell>
            <Table.ColumnHeaderCell>Stock</Table.ColumnHeaderCell>
            <Table.ColumnHeaderCell></Table.ColumnHeaderCell>
          </Table.Row>
        </Table.Header>
        <Table.Body>
          {products.map((product) => (
            <Table.Row key={product.id} data-testid={`inventory-row-${product.id}`}>
              <Table.Cell>{product.name}</Table.Cell>
              <Table.Cell>{product.category}</Table.Cell>
              <Table.Cell>{formatCurrency(product.price)}</Table.Cell>
              <Table.Cell>
                <TextField.Root
                  type="number"
                  min={0}
                  value={draftFor(product.id, product.stock)}
                  data-testid={`inventory-stock-input-${product.id}`}
                  style={{ width: 88 }}
                  onChange={(e) => setDrafts((d) => ({ ...d, [product.id]: Number(e.target.value) }))}
                />
                {product.stock === 0 && (
                  <Badge color="red" ml="2">
                    Out of stock
                  </Badge>
                )}
              </Table.Cell>
              <Table.Cell>
                <Button size="1" data-testid={`inventory-save-${product.id}`} onClick={() => handleSave(product.id)}>
                  {savedId === product.id ? "Saved" : "Save"}
                </Button>
                {errors[product.id] && (
                  <Callout.Root color="red" size="1" mt="2" data-testid={`inventory-error-${product.id}`}>
                    <Callout.Text>{errors[product.id]}</Callout.Text>
                  </Callout.Root>
                )}
              </Table.Cell>
            </Table.Row>
          ))}
        </Table.Body>
      </Table.Root>
    </Box>
  );
}
