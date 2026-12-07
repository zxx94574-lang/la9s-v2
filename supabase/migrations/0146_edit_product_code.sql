-- 0146 (Frank 12-07，待改 589)：物料档案里也能改 编码 / 金蝶名称（原来只能改 型号 / 种类 / 品牌 / 区分 / 通用性）
-- 编码：去空格转大写，不能空，不能和别的物料重；老单据挂的是物料本身，不受影响。金蝶那边要自己改成同一个。
create or replace function app.edit_product_info(p_product uuid, p jsonb)
returns void language plpgsql security definer set search_path = app, public as $$
declare v_org uuid; v_code text;
begin
  select org_id into v_org from app.products x where id = p_product;
  if v_org is null then raise exception 'NOT_FOUND: 物料不存在'; end if;
  perform app.require_role(v_org, 'admin');
  if p ? 'model' and coalesce(trim(p->>'model'), '') = '' then raise exception 'VALIDATION: 型号不能空'; end if;
  if p ? 'code' then
    v_code := upper(regexp_replace(coalesce(p->>'code', ''), '\s', '', 'g'));
    if v_code = '' then raise exception 'VALIDATION: 编码不能空'; end if;
    if exists (select 1 from app.products where org_id = v_org and code = v_code and id <> p_product) then raise exception 'VALIDATION: 编码 % 已经有别的物料在用了', v_code; end if;
  end if;
  update app.products set
    code = case when p ? 'code' then v_code else code end,
    kingdee_name = case when p ? 'kingdee_name' then nullif(trim(p->>'kingdee_name'), '') else kingdee_name end,
    model = case when p ? 'model' then upper(regexp_replace(trim(p->>'model'), '\s+', ' ', 'g')) else model end,
    category_id = case when p ? 'category_id' then (p->>'category_id')::uuid else category_id end,
    brand = case when p ? 'brand' then nullif(trim(p->>'brand'), '') else brand end,
    variant = case when p ? 'variant' then nullif(trim(p->>'variant'), '') else variant end,
    shared_models = case when p ? 'shared_models' then coalesce(array(select upper(trim(x)) from jsonb_array_elements_text(p->'shared_models') x where trim(x) <> ''), '{}') else shared_models end
  where id = p_product;
  perform app.audit(v_org, 'edit_product_info', 'products', p_product, jsonb_build_object('new', p));
exception when unique_violation then raise exception 'VALIDATION: 同种类下已经有这个型号了（或编码重了）';
end $$;
