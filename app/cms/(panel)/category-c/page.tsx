import { requireCmsPage } from "@/lib/cms/page";
import { can } from "@/lib/cms/auth";
import { CategoryCClient } from "./CategoryCClient";
export const metadata = { title: "Категория С" };
export default async function CategoryCPage() {
  const user = await requireCmsPage();
  if (!can(user, "settings.edit")) return <p>Настройки категории С доступны только администратору.</p>;
  return <CategoryCClient />;
}
