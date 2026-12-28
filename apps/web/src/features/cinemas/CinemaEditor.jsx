import { useForm } from 'react-hook-form';
import { zodResolver } from '@hookform/resolvers/zod';
import { useMutation } from '@tanstack/react-query';
import { z } from 'zod';
import { Dialog } from '../../components/ui/overlay.jsx';
import { Button } from '../../components/ui/button.jsx';
import { Input, Select } from '../../components/ui/fields.jsx';
import { createCinema, createCluster, updateCinema, updateCluster } from './cinemas.api.js';

const name = z.string().trim().min(1, 'Nhập tên.').max(200, 'Tối đa 200 ký tự.');
const address = z.string().trim().max(500, 'Tối đa 500 ký tự.');
const clusterSchema = z.object({
  code: z.string().trim().min(1, 'Nhập mã cụm rạp.').max(64, 'Tối đa 64 ký tự.'),
  name,
  address,
});
const cinemaSchema = z.object({
  clusterId: z.uuid('Chọn cụm rạp.'),
  name,
  address: address.min(1, 'Nhập địa chỉ rạp.'),
  phone: z.string().trim().max(50, 'Tối đa 50 ký tự.'),
});

export function CinemaEditor({
  cluster,
  record,
  options,
  selectedClusterId,
  accessToken,
  onClose,
  onSaved,
}) {
  const title = (record ? 'Chỉnh sửa ' : 'Thêm ') + (cluster ? 'cụm rạp' : 'rạp chiếu');
  const {
    register,
    handleSubmit,
    formState: { errors },
  } = useForm({
    resolver: zodResolver(cluster ? clusterSchema : cinemaSchema),
    defaultValues: {
      name: record?.name ?? '',
      address: record?.address ?? '',
      ...(cluster
        ? { code: record?.code ?? '' }
        : { clusterId: record?.clusterId ?? selectedClusterId, phone: record?.phone ?? '' }),
    },
  });
  const save = useMutation({
    mutationFn(values) {
      if (cluster) {
        const body = { ...values, address: values.address || null };
        return record
          ? updateCluster(record.id, body, accessToken)
          : createCluster(body, accessToken);
      }
      const body = { ...values, phone: values.phone || null };
      return record ? updateCinema(record.id, body, accessToken) : createCinema(body, accessToken);
    },
    onSuccess: onSaved,
  });
  return (
    <Dialog open title={title} onClose={onClose} busy={save.isPending}>
      <form
        noValidate
        className="space-y-4"
        onSubmit={handleSubmit((values) => save.mutate(values))}
      >
        {cluster ? (
          <Input
            label="Mã cụm rạp"
            placeholder="HCM-CENTRAL"
            error={errors.code?.message}
            {...register('code')}
          />
        ) : (
          <Select
            label="Cụm rạp"
            options={[{ value: '', label: 'Chọn cụm rạp' }, ...options]}
            error={errors.clusterId?.message}
            {...register('clusterId')}
          />
        )}
        <Input
          label={cluster ? 'Tên cụm rạp' : 'Tên rạp'}
          error={errors.name?.message}
          {...register('name')}
        />
        <Input
          label={cluster ? 'Địa chỉ cụm (tùy chọn)' : 'Địa chỉ rạp'}
          error={errors.address?.message}
          {...register('address')}
        />
        {!cluster && (
          <Input
            type="tel"
            label="Số điện thoại (tùy chọn)"
            error={errors.phone?.message}
            {...register('phone')}
          />
        )}
        {save.isError && (
          <p role="alert" className="text-destructive">
            {save.error.message}
          </p>
        )}
        <div className="flex justify-end gap-2 border-t border-border pt-4">
          <Button variant="outline" type="button" onClick={onClose} disabled={save.isPending}>
            Hủy
          </Button>
          <Button type="submit" loading={save.isPending}>
            {record ? 'Lưu thay đổi' : cluster ? 'Tạo cụm rạp' : 'Tạo rạp chiếu'}
          </Button>
        </div>
      </form>
    </Dialog>
  );
}
