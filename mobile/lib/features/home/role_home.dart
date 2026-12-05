import 'package:flutter/material.dart';

import '../../core/app_services.dart';
import '../../core/roles.dart';
import '../admin/presentation/admin_home.dart';
import '../assistant/presentation/assistant_screen.dart';
import '../auth/data/auth_models.dart';
import '../buyer/presentation/buyer_home.dart';
import '../supplier/presentation/supplier_home.dart';
import 'account_button.dart';

/// Opens the home screen for the role in the session (docs/flows.md, "Login").
class RoleHome extends StatelessWidget {
  const RoleHome({super.key, required this.session});

  final Session session;

  @override
  Widget build(BuildContext context) {
    final profile = session.profile;
    return switch (profile.user.role) {
      AppRole.supplier => SupplierHome(
          profile: profile,
          financing: AppServices.of(context).financingServiceFor(profile),
          assistant: AppServices.of(context).assistantServiceFor(profile),
        ),
      AppRole.buyer => BuyerHome(
          service: AppServices.of(context).buyerServiceFor(profile),
          buyerName: profile.business?.name ?? 'Buyer',
          actions: [
            AssistantButton(service: AppServices.of(context).assistantServiceFor(profile)),
            const AccountButton(),
          ],
        ),
      AppRole.zamtelAdmin || AppRole.zraAdmin => AdminHome(profile: profile),
    };
  }
}
