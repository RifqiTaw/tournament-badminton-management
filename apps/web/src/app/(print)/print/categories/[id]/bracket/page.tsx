import { BracketPrint } from "@/components/print/bracket-print";

export default async function PrintBracketPage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  return <BracketPrint categoryId={id} />;
}
