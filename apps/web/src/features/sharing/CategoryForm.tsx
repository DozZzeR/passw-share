import { useState } from 'react';
import type { FormEvent } from 'react';
import { describeError } from '../../shared/model/errors';
import type { Category } from '../../shared/model/types';
import { useAsyncAction } from '../../shared/model/useAsyncAction';
import { Button } from '../../shared/ui/Button';
import { ErrorBanner } from '../../shared/ui/ErrorBanner';
import { Field } from '../../shared/ui/Field';

interface CategoryFormProps {
  categories: readonly Category[];
  forbidden?: boolean;
  onCreate: (name: string, slug?: string) => Promise<void>;
}

export function CategoryForm({ categories, forbidden = false, onCreate }: CategoryFormProps) {
  const [name, setName] = useState('');
  const [slug, setSlug] = useState('');
  const { run, pending, error } = useAsyncAction();
  const fields = describeError(error).fieldErrors;

  const submit = (event: FormEvent) => {
    event.preventDefault();
    void run(async () => {
      await onCreate(name.trim(), slug.trim() || undefined);
      setName('');
      setSlug('');
    });
  };

  return (
    <form aria-label="New category" onSubmit={submit}>
      <h3>Categories</h3>
      <ErrorBanner error={error} />
      <Field label="Category name" required value={name} onValueChange={setName} error={fields.name} />
      <Field label="Slug (optional)" value={slug} onValueChange={setSlug} error={fields.slug} />
      <Button type="submit" disabled={pending}>Create category</Button>
      {forbidden ? (
        <p className="pws-hint">You do not have permission to view categories in this project.</p>
      ) : categories.length > 0 ? (
        <ul aria-label="Created categories">
          {categories.map((category) => (
            <li key={category.id}>{category.name} <code title={category.id}>{category.slug}</code></li>
          ))}
        </ul>
      ) : null}
    </form>
  );
}
